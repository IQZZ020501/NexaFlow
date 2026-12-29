/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import { act } from "@testing-library/react"
import type { ReactNode } from "react"

import { AuthenticatedLayout } from "@/components/app/authenticated-layout"
import { KnowledgeBasePage } from "@/components/knowledge/knowledge-base-page"
import { refreshCards, useResourcePage } from "@/components/resource-folders/resource-page-cache"
import { LanguageProvider } from "@/contexts/language-provider"
import {
  cleanup, fireEvent, jsonResponse, makeSession, mockNextNavigation,
  mockUseSession, render, resetFetch, screen, waitFor, withFetch, within,
} from "./helpers/dom"

const session = makeSession()
mockUseSession(session)
mockNextNavigation()
mock.module("@/components/app/top-bar", () => ({ TopBar: () => null }))
mock.module("@/components/app/operation-notification", () => ({
  SessionOperationNotification: () => null,
}))

afterEach(() => {
  cleanup()
  resetFetch()
  Object.assign(session, makeSession())
})

function tree(children: ReactNode = <KnowledgeBasePage />) {
  return (
    <LanguageProvider defaultLanguage="zh-Hans">
      <AuthenticatedLayout>{children}</AuthenticatedLayout>
    </LanguageProvider>
  )
}

function base(name: string, folder_id: string | null = null) {
  return {
    name, folder_id, id: "kb", workspace_id: "ws-1", description: "",
    status: "active", permission: "edit", created_by_user_id: "u-1",
    created_at: "2026-01-01", updated_at: "2026-01-01", document_count: 0, char_count: 0,
  }
}

test("restores the folder, search, panel and cards before refreshing in place", async () => {
  const pending = Promise.withResolvers<Response>()
  let reads = 0
  withFetch((url) => {
    if (url.includes("/resource-folders")) {
      return jsonResponse([{ id: "docs", name: "Archive", parent_id: null }])
    }
    if (url.includes("/knowledge-bases?")) {
      return ++reads === 1 ? jsonResponse([base("Report A", "docs")]) : pending.promise
    }
    return jsonResponse([])
  })
  const view = render(tree())
  fireEvent.click(await screen.findByText("Archive"))
  await screen.findByText("Report A")
  const search = () => screen.getByPlaceholderText("搜索知识库...") as HTMLInputElement
  fireEvent.change(search(), { target: { value: "Report" } })
  const panel = () => search().closest<HTMLElement>(".lg\\:overflow-y-auto")!
  panel().scrollTop = 317
  view.rerender(tree(null))
  view.rerender(tree())
  expect(reads).toBe(2)
  expect(search().value).toBe("Report")
  expect(panel().scrollTop).toBe(317)
  expect(screen.getByText("Report A")).toBeTruthy()
  expect(screen.queryByText("正在加载")).toBeNull()
  pending.resolve(jsonResponse([base("Report B", "docs")]))
  await screen.findByText("Report B")
  expect(screen.queryByText("Report A")).toBeNull()
})

test("keeps a deletion made during revalidation across subsequent visits", async () => {
  const pending = Promise.withResolvers<Response>()
  let reads = 0
  withFetch((url, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 204 })
    if (!url.includes("/knowledge-bases?")) return jsonResponse([])
    if (++reads === 2) return pending.promise
    return jsonResponse([base("Report")])
  })
  const view = render(tree())
  await screen.findByText("Report")
  view.rerender(tree(null))
  view.rerender(tree())
  fireEvent.pointerDown(screen.getByTitle("更多"))
  fireEvent.click(await screen.findByText("永久删除知识库"))
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", {name:"删除"}))
  await waitFor(() => expect(screen.queryByText("Report")).toBeNull())
  await act(async () => { pending.resolve(jsonResponse([base("Report")])) })
  expect(screen.queryByText("Report")).toBeNull()
  view.rerender(tree(null))
  view.rerender(tree())
  expect(screen.queryByText("Report")).toBeNull()
  await screen.findByText("Report")
})

test("keeps data on transient failure but evicts it on denied access", async () => {
  let code = 200
  withFetch((url) => url.includes("/knowledge-bases?")
    ? jsonResponse(code === 200 ? [base("Report")] : {detail:"unavailable"}, code)
    : jsonResponse([]))
  const view = render(tree())
  await screen.findByText("Report")
  for (const status of [500, 403]) {
    code = status
    view.rerender(tree(null))
    await act(async () => view.rerender(tree()))
    expect(Boolean(screen.queryByText("Report"))).toBe(status === 500)
  }
  view.rerender(tree(null))
  view.rerender(tree())
  expect(screen.queryByText("Report")).toBeNull()
  await screen.findByText("重试")
})

function Probe() {
  const page = useResourcePage("knowledge")
  return <span>{page.initial?.items[0]?.name ?? "empty"}</span>
}

for (const boundary of ["workspace", "user", "logout"]) {
  test(`discards snapshots across a ${boundary} change, even after switching back`, async () => {
    withFetch((url) => jsonResponse(url.includes("/knowledge-bases?") ? [base("Report")] : []))
    const view = render(tree())
    await screen.findByText("Report")
    view.rerender(tree(<Probe />))
    expect(screen.getByText("Report")).toBeTruthy()
    if (boundary === "workspace") session.selectedWorkspaceId = "ws-2"
    if (boundary === "user") session.me.user.id = "u-2"
    if (boundary === "logout") session.token = ""
    view.rerender(tree(<Probe />))
    expect(screen.queryByText("Report")).toBeNull()
    Object.assign(session, makeSession())
    view.rerender(tree(<Probe />))
    expect(screen.getByText("empty")).toBeTruthy()
  })
}

test("refreshes previously loaded batches up to the API limit and stops obsolete reads", async () => {
  const requests: number[] = []
  const read = async ({ limit, offset }: {limit: number; offset: number}) => {
    requests.push(limit)
    return Array.from({ length: Math.min(limit, 257 - offset) }, (_, i) => offset + i)
  }
  const result = await refreshCards(257, read, () => true)
  expect(requests).toEqual([200, 100])
  expect(result.items.at(-1)).toBe(256)
  expect(result.hasMore).toBe(false)
  requests.length = 0
  await refreshCards(500, read, () => false)
  expect(requests).toEqual([200])
  expect((await refreshCards(100, read, () => true)).hasMore).toBe(true)
})
