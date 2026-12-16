/* @jsxImportSource react */
import { expect, mock, test } from "bun:test"
import { mockNextNavigation, renderPage } from "./helpers/dom"
import { getURLFromRedirectError } from "next/dist/client/components/redirect"
import { isRedirectError } from "next/dist/client/components/redirect-error"

import SystemTabPage from "@/app/(dashboard)/system/[tab]/page"
import ToolsPage from "@/app/(platform)/app/tools/page"
import InvitationRoute from "@/app/(public)/invite/[token]/page"

mock.module("@/components/auth/invitation-page", () => ({
  InvitationPage: () => null,
}))
mock.module("@/components/system/system-shell", () => ({
  SystemShell: () => null,
}))
mock.module("@/components/tools/tools-page", () => ({
  ToolsPage: ({ initialKind }: { initialKind: string }) => <span>{initialKind}</span>,
}))

test("tools uses the first tab value and defaults to built-in tools", () => {
  const route = { search: "tab=mcp&tab=builtin" }
  mockNextNavigation(route)
  const view = renderPage(<ToolsPage />)
  expect(view.getByText("mcp")).toBeTruthy()
  route.search = ""
  view.rerender(<ToolsPage />)
  expect(view.getByText("builtin")).toBeTruthy()
  view.unmount()
})

test("invitation uses the first mode value", async () => {
  const params = Promise.resolve({ token: "invitation" })
  const generic = await InvitationRoute({
    params,
    searchParams: Promise.resolve({ mode: ["generic", "other"] }),
  })
  const targeted = await InvitationRoute({
    params,
    searchParams: Promise.resolve({ mode: ["other", "generic"] }),
  })
  expect(generic.props).toEqual({ token: "invitation", generic: true })
  expect(targeted.props.generic).toBe(false)
})

test("system resolves the tab on the server and redirects unsupported values", async () => {
  const valid = await SystemTabPage({ params: Promise.resolve({ tab: "memories" }) })
  expect(valid.props.activeTab).toBe("memories")
  try {
    await SystemTabPage({ params: Promise.resolve({ tab: "unknown" }) })
    throw new Error("Expected redirect")
  } catch (error) {
    if (!isRedirectError(error)) throw error
    expect(getURLFromRedirectError(error)).toBe("/system/workspaces")
  }
})
