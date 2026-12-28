/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import * as React from "react"

import { LanguageProvider } from "@/contexts/language-provider"
import type { TFunction } from "@/i18n"
import type { AgentFormState } from "@/components/agents/agents-page"
import type { Agent } from "@/lib/api/agents"
import type {
  WorkflowDefinition,
  WorkflowGraph,
  WorkflowNodeExecution,
  WorkflowRun,
  WorkflowVersion,
} from "@/lib/api/workflows"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"
import { translate } from "./helpers/translations"
import {
  jsonResponse,
  makeSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"
import { sseResponse } from "./helpers/run-stream"

const session = makeSession()
mock.module("@/contexts/session-context", () => ({
  useSession: () => session,
  useOptionalSession: () => session,
}))

let latestCanvasProps: {
  graph: WorkflowGraph
  onChange: (g: WorkflowGraph) => void
  onAddNodeReady?: (
    handler:
      | ((type: string, title?: string, config?: Record<string, unknown>) => void)
      | null
  ) => void
  focusNode?: { id: string } | null
  nodeErrors?: Record<string, string>
  runtimeStatuses?: Record<string, string>
} | null = null
const addedNodes: Array<{ type: string; title?: string }> = []

mock.module("next/dynamic", () => ({
  default: () =>
    function MockDynamicCanvas(props: Record<string, unknown>) {
      const p = props as NonNullable<typeof latestCanvasProps>
      latestCanvasProps = p
      const ready = p.onAddNodeReady
      React.useEffect(() => {
        ready?.((type, title) => {
          addedNodes.push({ type, title })
        })
        return () => ready?.(null)
      }, [ready])
      if (!p.graph) return null
      return (
        <div
          data-testid="mock-canvas"
          data-focus={p.focusNode?.id ?? ""}
          data-errors={JSON.stringify(p.nodeErrors ?? {})}
          data-statuses={JSON.stringify(p.runtimeStatuses ?? {})}
        >
          <button
            type="button"
            onClick={() => {
              const next = structuredClone(p.graph)
              next.nodes[0].data.title += "!"
              p.onChange(next)
            }}
          >
            mutate-graph
          </button>
        </div>
      )
    },
}))

const { WorkflowDetailWorkspace } = await import(
  "@/components/workflows/workflow-detail-workspace"
)

const t: TFunction = (key, values) => translate("zh-Hans", key, values)

const TS = "2026-09-28T00:00:00Z"

function makeGraph(): WorkflowGraph {
  const start = createWorkflowNode("start", "开始", 0)
  start.id = "start-1"
  const llm = createWorkflowNode("llm", "模型", 1)
  llm.id = "llm-1"
  llm.data.config = { model_id: "model-1", prompt: "{{start-1.question}}" }
  const end = createWorkflowNode("end", "结束", 2)
  end.id = "end-1"
  end.data.config = { output_template: "{{llm-1.text}}" }
  return {
    nodes: [start, llm, end],
    edges: [
      createWorkflowEdge("start-1", "llm-1"),
      createWorkflowEdge("llm-1", "end-1"),
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
}

function makeDefinition(
  overrides: Partial<WorkflowDefinition> = {}
): WorkflowDefinition {
  return {
    id: "def-1",
    workspace_id: "ws-1",
    agent_id: "wf-1",
    revision: 1,
    graph: makeGraph(),
    graph_hash: "hash-v1",
    updated_by_user_id: "u-1",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeVersion(
  overrides: Partial<WorkflowVersion> = {}
): WorkflowVersion {
  return {
    id: "ver-1",
    workspace_id: "ws-1",
    agent_id: "wf-1",
    version_number: 1,
    definition_revision: 1,
    graph: makeGraph(),
    graph_hash: "hash-v1",
    published_by_user_id: "u-1",
    created_at: TS,
    ...overrides,
  } as WorkflowVersion
}

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "run-1",
    workspace_id: "ws-1",
    agent_id: "wf-1",
    version_number: null,
    definition_revision: 1,
    source: "draft",
    status: "succeeded",
    inputs: { question: "hello" },
    outputs: { result: "world" },
    step_count: 3,
    token_usage: 42,
    last_error: null,
    graph_hash: "hash-v1",
    feedback: null,
    pending_form: null,
    tool_calls: [],
    created_by_user_id: "u-1",
    created_at: TS,
    started_at: TS,
    finished_at: TS,
    updated_at: TS,
    ...overrides,
  } as WorkflowRun
}

function makeExecution(
  overrides: Partial<WorkflowNodeExecution> = {}
): WorkflowNodeExecution {
  return {
    id: "exec-1",
    run_id: "run-1",
    node_id: "llm-1",
    node_type: "llm",
    status: "succeeded",
    sequence: 1,
    inputs: { prompt: "hello" },
    outputs: { text: "world" },
    model_usage: { total_tokens: 42 },
    duration_ms: 120,
    error: null,
    started_at: TS,
    finished_at: TS,
    ...overrides,
  }
}

function makeForm(overrides: Partial<AgentFormState> = {}): AgentFormState {
  return {
    id: "wf-1",
    appType: "workflow",
    name: "Demo Workflow",
    description: "desc",
    interactionConfig: {
      ...defaultInteractionConfig(),
      file_upload: true,
      prologue: "Welcome to workflow",
    },
    modelId: "model-1",
    imageModelId: "",
    instructions: "",
    knowledgeBaseIds: [],
    tools: [],
    skills: [],
    status: "active",
    ...overrides,
  }
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "wf-1",
    workspace_id: "ws-1",
    name: "Demo Workflow",
    description: "desc",
    application_type: "workflow",
    status: "active",
    published: true,
    can_edit: true,
    ...overrides,
  } as Agent
}

async function confirmDialog(buttonName: string) {
  const dialog = await screen.findByRole("dialog", { name: "确认操作" })
  fireEvent.click(within(dialog).getByRole("button", { name: buttonName }))
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
  )
}

const origClipboard = navigator.clipboard

afterEach(() => {
  cleanup()
  resetFetch()
  latestCanvasProps = null
  addedNodes.length = 0
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: origClipboard,
  })
})

describe("WorkflowDetailWorkspace coverage", () => {
  test("covers load error retry, version history error/retry/restore, unsaved guards, settings dialog, concurrent save, and publish errors", async () => {
    const notifications: Array<[string, string]> = []
    const viewChanges: string[] = []
    let backCalls = 0
    let discardCalls = 0
    let saveAppResult = true
    let failSaveApp = false
    let failDefOnce = true
    let failVersionsOnce = true
    let failRestoreOnce = true
    let failPublishOnce = true
    const publishNonUpstream = true
    const saveDeferred = Promise.withResolvers<Response>()
    let deferSave = false
    const def = makeDefinition()
    const ver1 = makeVersion({ version_number: 1, definition_revision: 1 })

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.endsWith("/definition") && method === "GET") {
        if (failDefOnce) {
          failDefOnce = false
          return jsonResponse({ detail: "load failed" }, 500)
        }
        return jsonResponse(def)
      }
      if (url.endsWith("/definition") && method === "PUT") {
        if (deferSave) {
          deferSave = false
          return saveDeferred.promise
        }
        const body = JSON.parse(String(init?.body))
        return jsonResponse({
          ...def,
          revision: (body.revision ?? 1) + 1,
          graph: body.graph,
        })
      }
      if (url.endsWith("/versions") && method === "GET") {
        if (failVersionsOnce) {
          failVersionsOnce = false
          return jsonResponse({ detail: "versions failed" }, 500)
        }
        return jsonResponse({ items: [ver1] })
      }
      if (url.includes("/versions/1/restore") && method === "POST") {
        if (failRestoreOnce) {
          failRestoreOnce = false
          return jsonResponse({ detail: "restore failed" }, 500)
        }
        return jsonResponse({ ...def, revision: 5 })
      }
      if (url.endsWith("/publish") && method === "POST") {
        if (failPublishOnce) {
          failPublishOnce = false
          if (publishNonUpstream) {
            return jsonResponse(
              { detail: "Node llm-1 references non-upstream node end-1" },
              422
            )
          }
        }
        return jsonResponse(makeVersion({ id: "ver-2", version_number: 2, definition_revision: 2 }))
      }
      if (url.includes("/runs")) return jsonResponse([])
      return jsonResponse({})
    })

    function Wrapper({
      standalone = false,
      isAppDirty = false,
    }: {
      standalone?: boolean
      isAppDirty?: boolean
    }) {
      const [form, setForm] = React.useState(makeForm())
      return (
        <WorkflowDetailWorkspace
          agent={makeAgent()}
          form={form}
          setForm={setForm}
          models={[]}
          knowledgeBases={[]}
          mcpServers={[]}
          token="tok"
          workspaceId="ws-1"
          canManagePublishing={true}
          isAppDirty={isAppDirty}
          isSavingApp={false}
          standalone={standalone}
          onDiscardAppChanges={() => {
            discardCalls += 1
          }}
          activeView="settings"
          onBack={() => {
            backCalls += 1
          }}
          onDelete={() => undefined}
          onSaveApp={async () => {
            if (failSaveApp) throw new Error("save app failed")
            return saveAppResult
          }}
          onViewChange={(v) => viewChanges.push(v)}
          notify={(kind, msg) => notifications.push([kind, msg])}
          t={t}
        />
      )
    }

    const view = renderPage(<Wrapper />)

    // 1. Initial definition load failure -> retry button (L1069-1085)
    expect(await screen.findByText("工作流加载失败")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await screen.findByTestId("mock-canvas")

    // 2. Version history failed -> open dialog -> retry -> restore fail then restore success (L672-681, L1010-1039, L1968-1986)
    fireEvent.click(screen.getByRole("button", { name: "版本历史" }))
    expect(await screen.findByText("版本记录加载失败")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await screen.findByText("v1")

    // Restore while clean: cancel first, then confirm and fail, then confirm and succeed
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await confirmDialog("取消")
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await confirmDialog("恢复")
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await confirmDialog("恢复")
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "工作流版本已恢复")).toBe(true)
    )

    // 3. Publish error with non-upstream node reference (L477-484, L783-789) then publish success
    fireEvent.click(screen.getByRole("button", { name: "发布版本" }))
    await waitFor(() =>
      expect(
        notifications.some(([, m]) => m.includes("请选择上游节点的变量"))
      ).toBe(true)
    )
    fireEvent.click(screen.getByRole("button", { name: "发布版本" }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m.includes("v2"))).toBe(true)
    )

    // 4. Edit graph -> beforeunload guard (L303-305) + concurrent edit during saveDraft (L718-733)
    fireEvent.click(screen.getByRole("button", { name: "mutate-graph" }))
    const ev = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)

    deferSave = true
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    // Mutate graph again while save is in flight!
    fireEvent.click(screen.getByRole("button", { name: "mutate-graph" }))
    await act(async () => {
      saveDeferred.resolve(
        jsonResponse({ ...def, revision: 6, graph: makeGraph() })
      )
    })
    await waitFor(() =>
      expect(
        notifications.some(([, m]) =>
          m.includes("已保存先前的修改，最新更改仍待保存")
        )
      ).toBe(true)
    )

    // 5. Switch view while dirty -> cancel then confirm discards changes (L415-438)
    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    await confirmDialog("取消")
    expect(viewChanges).toHaveLength(0)

    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    await confirmDialog("放弃更改")
    expect(viewChanges).toEqual(["overview"])
    expect(discardCalls).toBe(1)

    // 6. Standalone mode: dirty back confirm cancel & confirm (L1025-1039) + settings dialog with isAppDirty + onSaveApp failure
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <Wrapper standalone={true} isAppDirty={true} />
      </LanguageProvider>
    )
    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    await confirmDialog("取消")
    expect(backCalls).toBe(0)
    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    await confirmDialog("放弃更改")
    expect(backCalls).toBe(1)

    // handleSaveAll with isAppDirty=true & onSaveApp throwing (L761-762)
    failSaveApp = true
    const errCountBeforeSaveApp = notifications.filter(([k]) => k === "error").length
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeSaveApp
      )
    )
    failSaveApp = false

    // Settings dialog: open, switch to interaction tab, close with isAppDirty -> cancel then confirm, reopen & submit (L1044-1055, L2040-2140)
    fireEvent.click(screen.getByRole("button", { name: "应用设置" }))
    const settingsDialog = await screen.findByRole("dialog", { name: "工作流设置" })
    fireEvent.click(within(settingsDialog).getByRole("tab", { name: "交互设置" }))
    fireEvent.click(within(settingsDialog).getByRole("button", { name: "关闭" }))
    await confirmDialog("取消")
    expect(screen.getByRole("dialog", { name: "工作流设置" })).toBeTruthy()
    fireEvent.click(within(settingsDialog).getByRole("button", { name: "关闭" }))
    await confirmDialog("放弃更改")
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "工作流设置" })).toBeNull()
    )

    fireEvent.click(screen.getByRole("button", { name: "应用设置" }))
    const settingsDialog2 = await screen.findByRole("dialog", { name: "工作流设置" })
    saveAppResult = true
    fireEvent.submit(
      within(settingsDialog2).getByRole("button", { name: "保存" }).closest("form")!
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "工作流设置" })).toBeNull()
    )
  })

  test("covers live SSE streaming, approvals, runtime form, regenerate, feedback, copy, attachments, failed-node retry, and execution details", async () => {
    const notifications: Array<[string, string]> = []
    const def = makeDefinition()
    const ver1 = makeVersion()

    const runningInitial = makeRun({
      id: "run-live",
      status: "running",
      outputs: { result: "" },
      live_stream_epoch: "ep-1",
      live_stream_cursor: "1-0",
    })
    const awaitingApprovalRun = makeRun({
      id: "run-live",
      status: "awaiting_approval",
      outputs: { result: "partial output" },
      tool_calls: [
        {
          call_id: "call-1",
          tool_name: "shell",
          arguments: { cmd: "ls" },
          status: "awaiting_approval",
        } as unknown as NonNullable<WorkflowRun["tool_calls"]>[number],
      ],
    })
    const awaitingFormRun = makeRun({
      id: "run-live",
      status: "awaiting_input",
      outputs: { result: "need input" },
      pending_form: {
        runtime_node_id: "form-node-1",
        content: "请填写以下信息\n{{form}}",
        fields: [
          {
            variable: "topic",
            name: "主题",
            type: "text",
            is_required: true,
            show_default_value: false,
            default_value: "",
            options: [],
          },
        ],
      } as unknown as WorkflowRun["pending_form"],
    })
    const succeededRun = makeRun({
      id: "run-live",
      status: "succeeded",
      outputs: { result: "Final answer text" },
      feedback: null,
    })
    const failedRun = makeRun({
      id: "run-fail",
      status: "failed",
      inputs: { question: "retry me", files: [{ id: "f1", filename: "a.txt", content_type: "text/plain", size_bytes: 10, category: "document" }] },
      outputs: { result: "partial failed output" },
      last_error: "Workflow reranker content must contain non-empty text.",
    })

    const executionsMap: Record<string, WorkflowNodeExecution[]> = {
      "run-live": [
        makeExecution({
          id: "e-ok",
          run_id: "run-live",
          node_id: "llm-1",
          status: "succeeded",
          outputs: { text: "Final answer text" },
          model_usage: { total_tokens: 15 },
        }),
      ],
      "run-fail": [
        makeExecution({
          id: "e-fail",
          run_id: "run-fail",
          node_id: "llm-1",
          status: "failed",
          outputs: {},
          model_usage: {},
          error: "Workflow reranker content must contain non-empty text.",
        }),
        makeExecution({
          id: "e-skip",
          run_id: "run-fail",
          node_id: "end-1",
          node_type: "end",
          status: "skipped",
          outputs: {},
          model_usage: {},
          duration_ms: null,
        }),
      ],
    }

    let failApproval = true
    let failForm = true
    let failFeedback = true
    let failRegen = true
    let regenFailStream = false
    let nextCreateRun = failedRun
    let failCreateRun = false
    let liveStreamStep = 0

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.endsWith("/definition") && method === "GET") return jsonResponse(def)
      if (url.endsWith("/versions") && method === "GET") {
        return jsonResponse({ items: [ver1] })
      }
      if (url.includes("/runs?") && method === "GET") {
        return jsonResponse([runningInitial])
      }
      if (url.includes("/runs/run-live/stream")) {
        liveStreamStep += 1
        if (liveStreamStep === 1) {
          return sseResponse([
            { type: "workflow_node_started", node_id: "llm-1" },
            {
              type: "answer_delta",
              stream_epoch: "ep-1",
              live_sequence: "0-5",
              delta: "stale",
            },
            {
              type: "answer_delta",
              stream_epoch: "ep-1",
              live_sequence: "2-0",
              delta: "Hello ",
            },
            {
              type: "answer_delta",
              stream_epoch: "ep-2",
              live_sequence: "3-0",
              delta: "Fresh",
            },
            { type: "workflow_node_finished", node_id: "llm-1", status: "succeeded" },
            {
              type: "waiting",
              status: "awaiting_approval",
              tool_calls: awaitingApprovalRun.tool_calls,
            },
            { type: "complete", sequence: 2, run: awaitingApprovalRun },
          ])
        }
        if (liveStreamStep === 2) {
          return sseResponse([
            { type: "complete", sequence: 3, run: awaitingFormRun },
          ])
        }
        return sseResponse([
          { type: "complete", sequence: 4, run: succeededRun },
        ])
      }
      if (url.includes("/runs/run-regen/stream")) {
        if (regenFailStream) {
          return sseResponse([
            {
              type: "error",
              sequence: 1,
              run: makeRun({
                id: "run-regen",
                status: "failed",
                last_error: "Workflow HTTP write outcome is unknown.",
              }),
            },
          ])
        }
        return sseResponse([{ type: "complete", sequence: 1, run: succeededRun }])
      }
      if (url.includes("/runs/run-fail/stream")) {
        return sseResponse([{ type: "complete", sequence: 1, run: failedRun }])
      }
      if (url.endsWith("/nodes")) {
        const id = url.includes("run-fail") ? "run-fail" : "run-live"
        return jsonResponse({ items: executionsMap[id] ?? [] })
      }
      if (url.includes("/tool-calls/call-1/approval")) {
        if (failApproval) {
          failApproval = false
          return jsonResponse({ detail: "approve err" }, 500)
        }
        return jsonResponse(awaitingFormRun)
      }
      if (url.endsWith("/form")) {
        if (failForm) {
          failForm = false
          return jsonResponse({ detail: "form err" }, 500)
        }
        return jsonResponse(succeededRun)
      }
      if (url.includes("/regenerate")) {
        if (failRegen) {
          failRegen = false
          return jsonResponse({ detail: "regen err" }, 500)
        }
        return jsonResponse(makeRun({ id: "run-regen", status: "running" }))
      }
      if (url.includes("/feedback")) {
        if (failFeedback) {
          failFeedback = false
          return jsonResponse({ detail: "feedback err" }, 500)
        }
        const body = JSON.parse(String(init?.body))
        return jsonResponse({ ...succeededRun, feedback: body.value })
      }
      if (url.includes("/uploads")) {
        return jsonResponse([{ id: "up-1", filename: "note.txt" }])
      }
      if (url.endsWith("/runs") && method === "POST") {
        if (failCreateRun) {
          failCreateRun = false
          return jsonResponse({ detail: "run err" }, 500)
        }
        return jsonResponse(nextCreateRun)
      }
      return jsonResponse({})
    })

    // Clipboard: fail first, then succeed (L957-958)
    let failCopy = true
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          if (failCopy) {
            failCopy = false
            throw new Error("no clip")
          }
        },
      },
    })

    renderPage(
      <WorkflowDetailWorkspace
        agent={makeAgent()}
        form={makeForm()}
        setForm={() => undefined}
        models={[]}
        knowledgeBases={[]}
        mcpServers={[]}
        token="tok"
        workspaceId="ws-1"
        canManagePublishing={true}
        isAppDirty={false}
        isSavingApp={false}
        onDiscardAppChanges={() => undefined}
        activeView="settings"
        onBack={() => undefined}
        onDelete={() => undefined}
        onSaveApp={async () => true}
        onViewChange={() => undefined}
        notify={(kind, msg) => notifications.push([kind, msg])}
        t={t}
      />
    )

    await screen.findByTestId("mock-canvas")

    // Open run drawer via "查看运行结果" banner (L1308)
    const viewResultBtn = await screen.findByRole("button", { name: "查看运行结果" })
    fireEvent.click(viewResultBtn)
    const drawer = await screen.findByRole("dialog", { name: "运行工作流" })

    // Expand & collapse run drawer (L1396, L1417-1419)
    fireEvent.click(within(drawer).getByRole("button", { name: "展开" }))
    fireEvent.click(within(drawer).getByRole("button", { name: "收起" }))

    // Copy question: fail first ("复制失败"), then succeed ("已复制") (L957-958, L1486)
    const copyButtons = within(drawer).getAllByRole("button", { name: "复制" })
    fireEvent.click(copyButtons[0])
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "复制失败")).toBe(true)
    )
    fireEvent.click(copyButtons[0])
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "已复制")).toBe(true)
    )

    // Tool approval: error then success -> transitions to awaiting_input form (L851-877)
    const approveBtn = await within(drawer).findByRole("button", { name: "批准并执行" })
    const errCountBeforeApprove = notifications.filter(([k]) => k === "error").length
    fireEvent.click(approveBtn)
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeApprove
      )
    )
    fireEvent.click(approveBtn)
    const topicInput = await within(drawer).findByLabelText(/主题/)

    // Runtime form: error then success -> transitions to succeededRun (L881-901)
    fireEvent.change(topicInput, { target: { value: "AI" } })
    const formSubmitBtn = within(drawer).getByRole("button", { name: "提交表单" })
    const errCountBeforeForm = notifications.filter(([k]) => k === "error").length
    fireEvent.click(formSubmitBtn)
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeForm
      )
    )
    fireEvent.click(formSubmitBtn)
    await within(drawer).findByText("Final answer text")

    // Feedback: error reverts optimistic value, then success (L934-946)
    const upBtn = within(drawer).getByRole("button", { name: "点赞" })
    const errCountBeforeFb = notifications.filter(([k]) => k === "error").length
    fireEvent.click(upBtn)
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeFb
      )
    )
    fireEvent.click(upBtn)
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "success")).toBe(true)
    )

    // Regenerate: API error, then stream failure restoring previous run (L905-930)
    const regenBtn = within(drawer).getByRole("button", {
      name: "按上次配置重新生成",
    })
    const errCountBeforeRegen = notifications.filter(([k]) => k === "error").length
    fireEvent.click(regenBtn)
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeRegen
      )
    )
    regenFailStream = true
    fireEvent.click(regenBtn)
    await waitFor(() =>
      expect(notifications).toContainEqual(["error", "HTTP 写入结果不确定，请先核对远端状态。"])
    )
    await within(drawer).findByText("Final answer text")

    // Blank question submit shows validation error, typing clears it (L801-805, L1754-1798)
    const textarea = within(drawer).getByRole("textbox")
    fireEvent.submit(textarea.closest("form")!)
    expect(within(drawer).getByText("请输入问题")).toBeTruthy()
    fireEvent.change(textarea, { target: { value: "retry me" } })
    expect(within(drawer).queryByText("请输入问题")).toBeNull()

    // Attach file & remove attachment, then re-attach and submit via Enter (L1727, L1783-1816)
    const fileInput = drawer.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.click(within(drawer).getByRole("button", { name: "添加附件" }))
    fireEvent.change(fileInput, {
      target: { files: [new File(["hi"], "note.txt", { type: "text/plain" })] },
    })
    expect(within(drawer).getByText("note.txt")).toBeTruthy()
    fireEvent.click(within(drawer).getByRole("button", { name: /移除.*note\.txt/ }))
    expect(within(drawer).queryByText("note.txt")).toBeNull()
    fireEvent.change(fileInput, {
      target: { files: [new File(["hi"], "note.txt", { type: "text/plain" })] },
    })

    // First createWorkflowRun fails -> error notification (L831-847)
    failCreateRun = true
    const errCountBeforeRun = notifications.filter(([k]) => k === "error").length
    fireEvent.keyDown(textarea, { key: "Enter" })
    fireEvent.submit(textarea.closest("form")!)
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeRun
      )
    )

    // Second createWorkflowRun returns failedRun -> displays failed nodes, "用当前草稿再试" (with files warning), and execution details dialog!
    nextCreateRun = failedRun
    fireEvent.submit(textarea.closest("form")!)
    await within(drawer).findByText(/重排内容必须包含非空文本/)

    // Copy non-succeeded output button (L1668-1676)
    const copyBtns2 = within(drawer).getAllByRole("button", { name: "复制" })
    fireEvent.click(copyBtns2[copyBtns2.length - 1])

    // "用当前草稿再试" when previous run had files -> prompts to re-upload files (L1625-1630)
    fireEvent.click(within(drawer).getByRole("button", { name: "用当前草稿再试" }))
    await waitFor(() =>
      expect(
        notifications.some(([, m]) => m === "请重新上传文件后再试")
      ).toBe(true)
    )

    // Execution details dialog: shows failed & skipped executions, technical details, empty output, locate node (L1887-1946)
    fireEvent.click(within(drawer).getByRole("button", { name: "执行详情" }))
    const detailsDialog = await screen.findByRole("dialog", { name: "执行详情" })
    expect(within(detailsDialog).getByText("技术详情")).toBeTruthy()
    expect(within(detailsDialog).getAllByText("暂无输出内容").length).toBeGreaterThan(0)
    fireEvent.click(within(detailsDialog).getByRole("button", { name: "定位节点" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "执行详情" })).toBeNull()
    )
    expect(screen.getByTestId("mock-canvas").getAttribute("data-focus")).toBe(
      "llm-1"
    )
  })

  test("covers read-only published workflow view and empty versions state", async () => {
    const def = makeDefinition()
    withFetch((url) => {
      if (url.endsWith("/definition")) return jsonResponse(def)
      if (url.endsWith("/versions")) return jsonResponse({ items: [] })
      if (url.includes("/runs")) return jsonResponse([])
      return jsonResponse({})
    })

    renderPage(
      <WorkflowDetailWorkspace
        agent={makeAgent({ can_edit: false, published: false, status: "disabled" })}
        form={makeForm({ status: "disabled", interactionConfig: { ...defaultInteractionConfig(), prologue: "" } })}
        setForm={() => undefined}
        models={[]}
        knowledgeBases={[]}
        mcpServers={[]}
        token="tok"
        workspaceId="ws-1"
        canManagePublishing={false}
        isAppDirty={false}
        isSavingApp={false}
        onDiscardAppChanges={() => undefined}
        activeView="settings"
        onBack={() => undefined}
        onDelete={() => undefined}
        onSaveApp={async () => true}
        onViewChange={() => undefined}
        notify={() => undefined}
        t={t}
      />
    )

    await screen.findByTestId("mock-canvas")
    fireEvent.click(screen.getByRole("button", { name: "版本历史" }))
    expect(await screen.findByText("暂无已发布版本")).toBeTruthy()
  })
})
