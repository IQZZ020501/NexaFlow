/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import * as React from "react"

import { FilePreviewFrame } from "@/components/agents/artifacts/file-preview-frame"
import type { AgentFormState } from "@/components/agents/agents-page"
import { PublicWorkflowChat } from "@/components/workflows/public-workflow-chat"
import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import { translate } from "./helpers/translations"
import {  type TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import { ApiError } from "@/lib/api-client"
import { observeMessageStream, type MessageStreamEvent } from "@/lib/api/messages"
import type { ExternalWorkflowRun } from "@/lib/api/public-workflows"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import {
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  render,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"
import { sseResponse } from "./helpers/run-stream"

mockUseSession(makeSession())
mockNextNavigation()
mock.module("next/dynamic", () => ({ default: () => () => null }))

const { WorkflowDetailWorkspace } = await import(
  "@/components/workflows/workflow-detail-workspace"
)

afterEach(() => {
  cleanup()
  resetFetch()
})

test("WorkflowDetailWorkspace ignores silent token rotation without resetting graph or aborting stream", async () => {
  const graph = {
    nodes: [
      {
        id: "start",
        type: "workflow",
        position: { x: 0, y: 0 },
        data: { type: "start", title: "Start", config: {} },
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
  let definitionFetches = 0
  withFetch((url) => {
    if (url.endsWith("/definition")) {
      definitionFetches += 1
      return jsonResponse({ id: "definition", revision: 1, graph })
    }
    if (url.includes("/versions")) return jsonResponse({ items: [] })
    return jsonResponse([])
  })
  const form: AgentFormState = {
    id: "workflow",
    appType: "workflow",
    name: "Workflow",
    description: "",
    interactionConfig: defaultInteractionConfig(),
    modelId: "",
    imageModelId: "",
    instructions: "",
    knowledgeBaseIds: [],
    tools: [],
    skills: [],
    status: "active",
  }
  const t: TFunction = (key, values) => translate("zh-Hans", key, values)
  const propsForToken = (token: string) => (
    <LanguageProvider defaultLanguage="zh-Hans">
      <WorkflowDetailWorkspace
        agent={
          {
            id: "workflow",
            name: "Workflow",
            status: "active",
            can_edit: true,
          } as Agent
        }
        form={form}
        setForm={() => {}}
        models={[]}
        knowledgeBases={[]}
        mcpServers={[]}
        token={token}
        workspaceId="ws"
        canManagePublishing={false}
        isAppDirty={false}
        isSavingApp={false}
        onDiscardAppChanges={() => {}}
        activeView="settings"
        onBack={() => {}}
        onDelete={() => {}}
        onSaveApp={() => {}}
        onViewChange={() => {}}
        notify={() => {}}
        t={t}
      />
    </LanguageProvider>
  )

  const view = render(propsForToken("token-1"))
  await waitFor(() => expect(definitionFetches).toBe(1))

  view.rerender(propsForToken("token-2"))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(definitionFetches).toBe(1)
})

test("PublicWorkflowChat clears streamRef after tool approval so regeneration stays clickable", async () => {
  const pending: ExternalWorkflowRun = {
    id: "run-1",
    conversation_id: "conversation-1",
    inputs: { question: "查询" },
    outputs: {},
    status: "awaiting_approval",
    error: null,
    progress: [],
    pending_form: null,
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    started_at: null,
    finished_at: null,
    tool_calls: [
      {
        call_id: "llm:llm:0:lookup",
        turn: 0,
        tool_name: "lookup",
        tool_kind: "mcp",
        server_name: "",
        arguments: { id: "123" },
        status: "awaiting_approval",
        approval_required: true,
        last_error: null,
        approved_at: null,
        started_at: null,
        finished_at: null,
      },
    ],
  }
  let regenerateCount = 0
  let streamCount = 0
  withFetch((url) => {
    if (url.endsWith("/profile")) {
      return jsonResponse({
        id: "wf-1",
        name: "查询流",
        description: "",
        interaction_config: {
          prologue: "",
          tts_type: "NONE",
          file_upload: false,
          file_upload_setting: { file_upload_type: [] },
          user_input_title: "",
        },
      })
    }
    if (url.endsWith("/conversations")) return jsonResponse({ items: [] })
    if (url.includes("/approval")) {
      return jsonResponse({ ...pending, status: "queued", tool_calls: [] })
    }
    if (url.includes("/regenerate")) {
      regenerateCount += 1
      return jsonResponse({
        ...pending,
        id: "run-2",
        status: "succeeded",
        outputs: { result: "重新生成完成" },
        tool_calls: [],
      })
    }
    if (url.includes("/stream")) {
      streamCount += 1
      const targetId = streamCount === 1 ? "run-1" : "run-2"
      return sseResponse([
        {
          type: "complete",
          sequence: 2,
          run: {
            ...pending,
            id: targetId,
            status: "succeeded",
            outputs: {
              result: streamCount === 1 ? "首次完成" : "重新生成完成",
            },
            tool_calls: [],
          },
        },
      ])
    }
    if (url.includes("/runs?")) {
      return jsonResponse({ items: [pending], total: 1 })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(
    <PublicWorkflowChat
      workflowId="wf-1"
      initialConversationId="conversation-1"
    />
  )
  const approve = await screen.findByRole("button", { name: "批准并执行" })
  fireEvent.click(approve)
  await waitFor(() => expect(screen.getByText("首次完成")).toBeTruthy())

  const regen = await screen.findByRole("button", { name: "重新生成" })
  fireEvent.click(regen)
  await waitFor(() => expect(regenerateCount).toBe(1))
  await waitFor(() => expect(screen.getByText("重新生成完成")).toBeTruthy())
})

test("observeMessageStream throws genuine ApiError, parses CRLF SSE, and cancels reader on abort", async () => {
  withFetch(() => new Response("Unauthorized", { status: 401 }))
  const controller401 = new AbortController()
  let caught: unknown = null
  try {
    await observeMessageStream("token", null, controller401.signal, () => {})
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ApiError)
  expect((caught as ApiError).status).toBe(401)

  let readerCancelled = false
  const received: MessageStreamEvent[] = []
  const encoder = new TextEncoder()
  const controllerAbort = new AbortController()
  withFetch(
    () =>
      new Response(
        new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(
              encoder.encode(
                'event: announcement.published\r\nid: global:1-0\r\ndata: {"type":"announcement.published","message_id":"m-1","scope_type":"global","workspace_id":null}\r\n\r\n'
              )
            )
          },
          cancel() {
            readerCancelled = true
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      )
  )

  const streamPromise = observeMessageStream(
    "token",
    null,
    controllerAbort.signal,
    (event) => {
      received.push(event)
      controllerAbort.abort()
    }
  )
  await streamPromise.catch(() => undefined)
  expect(received).toEqual([
    {
      type: "announcement.published",
      message_id: "m-1",
      scope_type: "global",
      workspace_id: null,
    },
  ])
  expect(readerCancelled).toBe(true)
})

test("FilePreviewFrame does not restart 30s timeout or fail when UI language switches", async () => {
  const testWindow = window as unknown as {
    happyDOM?: { setURL: (url: string) => void }
  }
  testWindow.happyDOM?.setURL("https://nexaflow.example/")
  const bytes = new TextEncoder().encode("PK\x03\x04").buffer
  const originalSetTimeout = window.setTimeout
  const originalClearTimeout = window.clearTimeout
  let timeoutSchedules = 0
  let errorCalls = 0
  window.setTimeout = ((...args: Parameters<typeof window.setTimeout>) => {
    if (args[1] === 30_000) timeoutSchedules += 1
    return originalSetTimeout(...args)
  }) as typeof window.setTimeout

  function Harness() {
    const { setLanguage } = useLanguage()
    const [format] = React.useState<"docx">("docx")
    return (
      <>
        <button onClick={() => setLanguage("en")}>switch-en</button>
        <FilePreviewFrame
          format={format}
          bytes={bytes}
          title="report.docx"
          onError={() => {
            errorCalls += 1
          }}
        />
      </>
    )
  }

  try {
    renderPage(<Harness />)
    expect(timeoutSchedules).toBe(1)
    fireEvent.click(screen.getByText("switch-en"))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(timeoutSchedules).toBe(1)
    expect(errorCalls).toBe(0)
  } finally {
    window.setTimeout = originalSetTimeout
    window.clearTimeout = originalClearTimeout
  }
})
