/* @jsxImportSource react */
import { expect, mock, test } from "bun:test"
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
  ToolsPage: () => null,
}))

test("tools uses the first tab value and defaults to built-in tools", async () => {
  const tools = await ToolsPage({ searchParams: Promise.resolve({ tab: ["mcp", "builtin"] }) })
  const fallback = await ToolsPage({ searchParams: Promise.resolve({}) })
  expect(tools.props.initialKind).toBe("mcp")
  expect(fallback.props.initialKind).toBe("builtin")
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
