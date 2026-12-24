/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { translate } from "./helpers/translations"
import { type TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import type { WorkflowGraph } from "@/lib/api/workflows"
import type { AgentFormState } from "@/components/agents/agents-page"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"
import {
  jsonResponse,
  makeSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

const session = makeSession()
mock.module("@/contexts/session-context", () => ({
  useSession: () => session,
  useOptionalSession: () => session,
}))
mock.module("next/dynamic", () => ({
  default:
    () =>
    ({
      nodeErrors,
      focusNode,
      graph,
      graphRevision,
      onChange,
    }: {
      graph: WorkflowGraph
      graphRevision: number
      onChange: (graph: WorkflowGraph) => void
      nodeErrors?: Record<string, string>
      focusNode?: { id: string }
    }) =>
      nodeErrors ? (
        <>
          <output
            data-testid="canvas"
            data-focus={focusNode?.id}
            data-title={graph.nodes[0]?.data.title}
            data-revision={graphRevision}
          >
            {Object.values(nodeErrors).join(",")}
          </output>
          <button
            type="button"
            onClick={() => {
              const next = structuredClone(graph)
              next.nodes[0].data.title += "!"
              onChange(next)
            }}
          >
            edit graph
          </button>
        </>
      ) : null,
}))
const { WorkflowDetailWorkspace } =
  await import("@/components/workflows/workflow-detail-workspace")

afterEach(() => {
  cleanup()
  resetFetch()
})
function renderWorkspace(onSaveApp = async () => true) {
  const form: AgentFormState = {
    id: "workflow",
    appType: "workflow",
    name: "Workflow",
    description: "",
    interactionConfig: defaultInteractionConfig(),
    modelId: "model",
    imageModelId: "",
    instructions: "",
    knowledgeBaseIds: [],
    tools: [],
    skills: [],
    status: "active",
  }
  const t: TFunction = (key, values) => translate("zh-Hans", key, values)
  renderPage(
    <WorkflowDetailWorkspace
      agent={
        {
          id: "workflow",
          name: "Workflow",
          status: "active",
          published: true,
          can_edit: true,
        } as Agent
      }
      form={form}
      setForm={() => {}}
      models={[]}
      knowledgeBases={[]}
      mcpServers={[]}
      token="token"
      workspaceId="ws"
      canManagePublishing={true}
      isAppDirty={false}
      isSavingApp={false}
      onDiscardAppChanges={() => {}}
      activeView="settings"
      onBack={() => {}}
      onDelete={() => {}}
      onSaveApp={onSaveApp}
      onViewChange={() => {}}
      notify={() => {}}
      t={t}
    />
  )
}

test("workflow debugging sends on Enter while Shift and IME composition keep editing", async () => {
  const graph = { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }
  withFetch((url) =>
    jsonResponse(
      url.endsWith("/definition")
        ? { id: "definition", revision: 1, graph }
        : url.includes("/versions")
          ? { items: [] }
          : []
    )
  )
  renderWorkspace()
  const debug = await screen.findByRole("button", { name: "试运行" })
  expect(screen.getByRole("button", { name: "发布版本" })).toBeTruthy()
  const shortcut = { name: "创建自动化" }
  expect(screen.queryAllByRole("link", shortcut).length).toBe(0)
  expect(screen.queryAllByRole("button", shortcut).length).toBe(0)
  fireEvent.click(debug)
  const input = within(
    screen.getByRole("dialog", { name: "运行工作流" })
  ).getByRole("textbox", { name: "请输入问题" }) as HTMLTextAreaElement
  let submits = 0
  input.form!.requestSubmit = () => {
    submits += 1
  }
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true })
  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  expect(submits).toBe(0)
  fireEvent.keyDown(input, { key: "Enter" })
  expect(submits).toBe(1)
})

function knowledgeGraph(): WorkflowGraph {
  const start = createWorkflowNode("start", "Start", 0)
  const step = createWorkflowNode("knowledge", "Lookup", 1, undefined, start.id)
  const end = createWorkflowNode("end", "End", 2, { outputs: {} })
  return {
    nodes: [start, step, end],
    edges: [
      createWorkflowEdge(start.id, step.id),
      createWorkflowEdge(step.id, end.id),
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
}

test("a blank canvas waits until validation to ask for its end node", async () => {
  const graph = knowledgeGraph()
  graph.nodes = graph.nodes.slice(0, 1)
  graph.edges = []
  withFetch((url) =>
    jsonResponse(
      url.endsWith("/definition")
        ? { id: "definition", revision: 1, graph }
        : url.includes("/versions")
          ? { items: [] }
          : []
    )
  )
  renderWorkspace()
  const canvas = await screen.findByTestId("canvas")
  expect(canvas.textContent).toBe("")
  fireEvent.click(screen.getByRole("button", { name: "发布版本" }))
  expect(canvas.textContent).toBe("请添加结束节点")
  expect(canvas.dataset.focus).toBe(graph.nodes[0].id)
})

test("incomplete drafts focus the missing knowledge base before debug or publish and retain the question", async () => {
  const graph = knowledgeGraph()
  let writes = 0
  withFetch((url, init) => {
    if (init?.method === "POST") writes++
    if (url.endsWith("/definition"))
      return jsonResponse({ id: "definition", revision: 1, graph })
    return jsonResponse(url.includes("/versions") ? { items: [] } : [])
  })
  renderWorkspace()
  const canvas = await screen.findByTestId("canvas")
  expect(canvas.textContent).toBe("请选择知识库")
  const debug = screen.getByRole("button", { name: "试运行" })
  fireEvent.click(debug)
  const input = () =>
    screen.getByRole("textbox", { name: "请输入问题" }) as HTMLTextAreaElement
  fireEvent.change(input(), { target: { value: "Find this" } })
  fireEvent.submit(input().form!)
  expect(canvas.dataset.focus).toBe(graph.nodes[1].id)
  expect(screen.queryByRole("dialog", { name: "运行工作流" })).toBeNull()
  fireEvent.click(debug)
  expect(input().value).toBe("Find this")
  fireEvent.click(screen.getByRole("button", { name: "发布版本" }))
  expect(writes).toBe(0)
})

test("a failed node in the current graph can be located directly from the run result", async () => {
  const graph = knowledgeGraph()
  const step = graph.nodes[1]
  step.data.config.knowledge_base_ids = ["kb"]
  withFetch((url) => {
    if (url.endsWith("/definition"))
      return jsonResponse({
        id: "definition",
        revision: 1,
        graph,
        graph_hash: "abc",
      })
    if (url.includes("/versions")) return jsonResponse({ items: [] })
    if (url.endsWith("/nodes"))
      return jsonResponse({
        items: [
          {
            id: "step",
            node_id: step.id,
            run_id: "run",
            status: "failed",
            node_type: "knowledge",
            error: "Workflow node execution failed.",
            inputs: {},
            outputs: {},
            model_usage: {},
          },
        ],
      })
    return jsonResponse([
      {
        id: "run",
        source: "draft",
        graph_hash: "abc",
        inputs: { question: "Find" },
        outputs: {},
        last_error: "Workflow execution failed.",
        status: "failed",
        step_count: 2,
        token_usage: 0,
      },
    ])
  })
  renderWorkspace()
  fireEvent.click(await screen.findByRole("button", { name: "查看运行结果" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "定位节点 · Lookup" })
  )
  expect(screen.getByTestId("canvas").dataset.focus).toBe(step.id)
  expect(screen.queryByRole("dialog", { name: "运行工作流" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "查看运行结果" }))
  expect(screen.queryByText("Workflow node execution failed.")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "执行详情" }))
  const details = within(
    await screen.findByRole("dialog", { name: "执行详情" })
  )
  fireEvent.click(details.getByText("Lookup"))
  fireEvent.click(details.getByText("技术详情"))
  expect(details.getByText("Workflow node execution failed.")).toBeTruthy()
  expect(details.getByText("输入内容")).toBeTruthy()
  fireEvent.click(details.getByRole("button", { name: "定位节点" }))
  expect(screen.queryByRole("dialog", { name: "执行详情" })).toBeNull()
})

test("publishing points server reference errors back to the referencing card", async () => {
  const graph = knowledgeGraph()
  const [, step, end] = graph.nodes
  step.data.config.knowledge_base_ids = ["kb"]
  step.data.config.query = `{{${end.id}.result}}`
  withFetch((url, init) => {
    if (init?.method === "POST")
      return jsonResponse(
        {
          detail: `Node ${step.id} references non-upstream node ${end.id}.`,
        },
        422
      )
    if (url.endsWith("/definition"))
      return jsonResponse({ id: "definition", revision: 1, graph })
    return jsonResponse(url.includes("/versions") ? { items: [] } : [])
  })
  renderWorkspace()
  fireEvent.click(await screen.findByRole("button", { name: "发布版本" }))
  expect((await screen.findByText("请选择上游节点的变量")).dataset.focus).toBe(
    step.id
  )
})

test("saving an earlier edit preserves newer edits without resetting canvas history or publishing the wrong graph", async () => {
  const graph = knowledgeGraph()
  graph.nodes[1].data.config.knowledge_base_ids = ["kb"]
  const saved: number[] = []
  const published: number[] = []
  let finishSave: (() => void) | undefined
  withFetch((url, init) => {
    if (url.endsWith("/definition")) {
      if (init?.method !== "PUT")
        return jsonResponse({ id: "d", revision: 1, graph })
      const body = JSON.parse(String(init.body))
      saved.push(body.expected_revision)
      const response = jsonResponse({
        id: "d",
        revision: body.expected_revision + 1,
        graph: body.graph,
      })
      if (saved.length === 1)
        return new Promise<Response>((resolve) => {
          finishSave = () => resolve(response)
        })
      return response
    }
    if (url.endsWith("/publish")) {
      published.push(JSON.parse(String(init?.body)).expected_revision)
      return jsonResponse({ id: "v", version_number: 1, graph_hash: "abc" })
    }
    return jsonResponse(url.includes("/versions") ? { items: [] } : [])
  })
  renderWorkspace()
  const canvas = await screen.findByTestId("canvas")
  const edit = screen.getByText("edit graph")
  const publish = () => screen.getByRole("button", { name: "发布版本" })
  fireEvent.click(edit)
  const closeEvent = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(closeEvent)
  expect(closeEvent.defaultPrevented).toBe(true)
  fireEvent.click(publish())
  await waitFor(() => expect(finishSave).toBeDefined())
  fireEvent.click(edit)
  await act(async () => finishSave!())
  await screen.findByRole("button", { name: "发布版本" })
  expect(canvas.dataset.title).toBe("Start!!")
  expect(canvas.dataset.revision).toBe("1")
  expect(
    (screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled
  ).toBe(false)
  expect(published).toEqual([])
  await act(async () => {
    fireEvent.click(publish())
  })
  await waitFor(() => expect(published).toEqual([3]))
  expect(saved).toEqual([1, 2])
  expect(canvas.dataset.revision).toBe("3")
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  ).toBe(true)
})

test("definition retry and application settings work even when version history is unavailable", async () => {
  let attempts = 0
  withFetch((url) => {
    if (url.endsWith("/definition"))
      return ++attempts === 1
        ? jsonResponse({}, 503)
        : jsonResponse({ id: "d", revision: 1, graph: knowledgeGraph() })
    return url.includes("/versions") ? jsonResponse({}, 503) : jsonResponse([])
  })
  let saves = 0
  renderWorkspace(async () => ++saves === 2)
  fireEvent.click(await screen.findByRole("button", { name: "重试" }))
  expect(await screen.findByTestId("canvas")).toBeTruthy()
  expect(screen.queryByText("开场白")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "应用设置" }))
  const settings = within(
    await screen.findByRole("dialog", { name: "工作流设置" })
  )
  expect(settings.getByLabelText("工作流名称")).toBeTruthy()
  expect(settings.getByText("状态")).toBeTruthy()
  fireEvent.mouseDown(settings.getByRole("tab", { name: "交互设置" }), {
    button: 0,
    ctrlKey: false,
  })
  expect(await settings.findByText("开场白")).toBeTruthy()
  expect(settings.getByText("文件上传")).toBeTruthy()
  const save = settings.getByRole("button", { name: "保存" })
  await act(async () => {
    fireEvent.click(save)
  })
  expect(settings.getByText("文件上传")).toBeTruthy()
  await act(async () => {
    fireEvent.click(save)
  })
  expect(screen.queryByRole("dialog", { name: "工作流设置" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "版本历史" }))
  expect(await screen.findByText("版本记录加载失败")).toBeTruthy()
})

test("trying an old answer again submits its question against the current draft revision", async () => {
  const graph = knowledgeGraph()
  graph.nodes[1].data.config.knowledge_base_ids = ["kb"]
  const requests: unknown[] = []
  withFetch((url, init) => {
    if (url.endsWith("/definition"))
      return jsonResponse({ id: "d", revision: 3, graph_hash: "new", graph })
    if (url.includes("/versions")) return jsonResponse({ items: [] })
    if (url.endsWith("/nodes"))
      return jsonResponse({
        items: [
          {
            id: "step",
            node_type: "knowledge",
            run_id: "run",
            status: "succeeded",
            inputs: {},
            model_usage: {},
            outputs: { paragraph_list: [{ document: "Manual", content: "A" }] },
          },
        ],
      })
    if (init?.method === "POST") {
      requests.push(JSON.parse(String(init.body)))
      return jsonResponse({ detail: "Conflict" }, 409)
    }
    return jsonResponse([
      {
        id: "run",
        source: "draft",
        graph_hash: "old",
        definition_revision: 1,
        inputs: { question: "Find" },
        outputs: { result: "Found" },
        status: "succeeded",
        step_count: 3,
        token_usage: 20,
      },
    ])
  })
  renderWorkspace()
  fireEvent.click(await screen.findByRole("button", { name: "试运行" }))
  const panel = within(
    await screen.findByRole("dialog", { name: "运行工作流" })
  )
  expect(await panel.findByText("上次运行结果")).toBeTruthy()
  expect(await panel.findByText("检索到 1 段资料")).toBeTruthy()
  fireEvent.click(panel.getByRole("button", { name: "用当前草稿再试" }))
  await waitFor(() =>
    expect(requests).toEqual([
      { question: "Find", source: "draft", expected_revision: 3 },
    ])
  )
  expect(
    (panel.getByRole("textbox", { name: "请输入问题" }) as HTMLTextAreaElement)
      .value
  ).toBe("Find")
})

test("restoring warns before discarding local edits and advances the canvas only on confirmation", async () => {
  const graph = knowledgeGraph()
  const revisions: number[] = []
  withFetch((url, init) => {
    if (url.endsWith("/definition"))
      return jsonResponse({ id: "d", revision: 4, graph })
    if (url.endsWith("/restore")) {
      revisions.push(JSON.parse(String(init?.body)).expected_revision)
      return jsonResponse({ id: "d", revision: 5, graph })
    }
    if (url.includes("/versions"))
      return jsonResponse({
        items: [
          {
            id: "v",
            version_number: 2,
            definition_revision: 3,
            graph_hash: "abc",
            created_at: "2026-01-01T00:00:00Z",
            graph,
          },
        ],
      })
    return jsonResponse([])
  })
  renderWorkspace()
  fireEvent.click(await screen.findByText("edit graph"))
  fireEvent.click(screen.getByRole("button", { name: "版本历史" }))
  const history = within(
    await screen.findByRole("dialog", { name: "版本历史" })
  )
  const ask = async () => {
    fireEvent.click(await history.findByRole("button", { name: "恢复" }))
    const dialog = within(
      await screen.findByRole("dialog", { name: "确认操作" })
    )
    expect(
      dialog.getByText(/恢复版本 v2 .*未保存的画布更改会丢失/)
    ).toBeTruthy()
    return dialog
  }
  fireEvent.click((await ask()).getByRole("button", { name: "取消" }))
  expect(revisions).toEqual([])
  expect(screen.getByTestId("canvas").dataset.title).toBe("Start!")
  fireEvent.click((await ask()).getByRole("button", { name: "恢复" }))
  await waitFor(() =>
    expect(screen.getByTestId("canvas").dataset.revision).toBe("5")
  )
  expect(screen.getByTestId("canvas").dataset.title).toBe("Start")
  expect(revisions).toEqual([4])
})
