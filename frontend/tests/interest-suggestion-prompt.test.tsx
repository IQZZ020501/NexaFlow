/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"

import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import { LanguageProvider } from "@/contexts/language-provider"
import {
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
  jsonResponse,
} from "./helpers/dom"

mockUseSession()

const suggestion = {
  id: "interest-1",
  topic: "AI Agent",
  conversation_count: 3,
  updated_at: "2026-12-20T10:00:00+08:00",
}

afterEach(() => {
  cleanup()
  resetFetch()
})

test("confirms a conversation interest with its suggestion version", async () => {
  const requests: { url: string; method: string; body: unknown }[] = []
  withFetch((url, init) => {
    requests.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    if (init?.method === "PUT") return jsonResponse({})
    return jsonResponse({ items: [suggestion], processing: false })
  })

  renderPage(
    <InterestSuggestionPrompt
      workspaceId="workspace-1"
      token="token"
      runId="run-1"
      runStatus="succeeded"
    />
  )

  expect(await screen.findByText("将“AI Agent”加入兴趣主题吗？")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "关注" }))

  await waitFor(() =>
    expect(screen.queryByText("将“AI Agent”加入兴趣主题吗？")).toBeNull()
  )
  expect(requests.at(-1)).toEqual({
    url: "/api/v1/workspaces/workspace-1/memories/interests/interest-1",
    method: "PUT",
    body: {
      status: "confirmed",
      expected_updated_at: "2026-12-20T10:00:00+08:00",
    },
  })
})

test("waits for background extraction and defers without changing the saved topic", async () => {
  const original = window.setTimeout
  const requests: string[] = []
  let elapsed = 0
  window.setTimeout = ((...args: Parameters<typeof window.setTimeout>) => {
    const delay = args[1] ?? 0
    if (delay >= 3000) {
      elapsed += delay
      args[1] = 0
    }
    return original(...args)
  }) as typeof window.setTimeout
  try {
    withFetch((_, init) => {
      requests.push(init?.method ?? "GET")
      const processing = elapsed < 35000
      return jsonResponse({ items: processing ? [] : [suggestion], processing })
    })
    renderPage(
      <InterestSuggestionPrompt
        workspaceId="workspace-1"
        token="token"
        runId="run-1"
        runStatus="succeeded"
      />
    )
    fireEvent.click(
      await screen.findByRole("button", { name: "暂不处理" }, { timeout: 1500 })
    )
    expect(screen.queryByRole("region", { name: "兴趣主题" })).toBeNull()
    expect(elapsed).toBeGreaterThanOrEqual(35000)
    expect(requests.every((method) => method === "GET")).toBe(true)
  } finally {
    window.setTimeout = original
  }
})

test("ignores a late response from the previous conversation", async () => {
  let resolve!: (response: Response) => void
  const first = new Promise<Response>((done) => {
    resolve = done
  })
  let firstSignal: AbortSignal | null | undefined
  withFetch((url, init) => {
    if (url.endsWith("run-1")) {
      firstSignal = init?.signal
      return first
    }
    return jsonResponse({ items: [], processing: false })
  })
  const prompt = (runId: string) => (
    <InterestSuggestionPrompt
      workspaceId="workspace-1"
      token="token"
      runId={runId}
      runStatus="succeeded"
    />
  )
  const view = renderPage(prompt("run-1"))
  await waitFor(() => expect(firstSignal?.aborted).toBe(false))
  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      {prompt("run-2")}
    </LanguageProvider>
  )
  expect(firstSignal?.aborted).toBe(true)
  await act(async () => {
    resolve(jsonResponse({ items: [suggestion], processing: false }))
  })
  expect(screen.queryByRole("region", { name: "兴趣主题" })).toBeNull()
})
