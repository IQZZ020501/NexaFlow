/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { Position } from "@xyflow/react"
import WorkflowCanvas from "@/components/workflows/workflow-canvas"
import { WorkflowEdgeCard } from "@/components/workflows/workflow-edge"
import { WorkflowNodePalette } from "@/components/workflows/workflow-node-palette"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import { createWorkflowNode, createWorkflowEdge } from "@/lib/workflows/graph"
import type { Agent } from "@/lib/api/agents"
import type { WorkflowGraph } from "@/lib/api/workflows"
import type { TFunction } from "@/i18n"
import { mockUseSession, renderPage } from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)
afterEach(cleanup)

test("the connection palette attaches to the plus and reuses an existing end", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  let added = ""
  let closes = 0
  renderPage(
    <WorkflowNodePalette
      tools={[]}
      agents={[]}
      graph={graph}
      anchor={document.body}
      t={t}
      onClose={() => closes++}
      onAdd={(type) => {
        added = type
      }}
    />
  )
  expect(screen.queryByRole("button", { name: "开始节点" })).toBeNull()
  fireEvent.click(await screen.findByRole("button", { name: "连接到结束节点" }))
  expect(added).toBe("end")
  expect(closes).toBe(1)
})

test("the insertion palette can be closed on mobile and hides the end action", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  let closes = 0
  renderPage(
    <WorkflowNodePalette
      tools={[]}
      agents={[]}
      graph={graph}
      anchor={document.body}
      inserting
      t={t}
      onClose={() => closes++}
      onAdd={() => {}}
    />
  )
  expect(screen.queryByRole("button", { name: "连接到结束节点" })).toBeNull()
  fireEvent.click(await screen.findByRole("button", { name: "关闭" }))
  expect(closes).toBe(1)
})

test("a wire shows only a centered delete action on hover, even after selection", () => {
  let deleted = ""
  const wire = (readOnly: boolean, selected = false, touch = false) => (
    <svg>
      <WorkflowEdgeCard
        id="wire"
        source="a"
        target="b"
        type="workflow"
        sourceX={20}
        sourceY={20}
        targetX={400}
        targetY={120}
        sourcePosition={Position.Right}
        targetPosition={Position.Left}
        data={{
          readOnly,
          touch,
          deleteLabel: "Delete",
          onDelete: (id) => {
            deleted = id
          },
        }}
        selected={selected}
      />
    </svg>
  )
  const view = render(wire(false))
  const path = view.container.querySelector("path")!
  expect(screen.queryAllByRole("button")).toHaveLength(0)
  fireEvent.mouseEnter(path)
  const remove = screen.getByRole("button", { name: "Delete" })
  expect(screen.getAllByRole("button")).toHaveLength(1)
  const label = remove.closest("foreignObject")!
  expect(
    Number(label.getAttribute("x")) + Number(label.getAttribute("width")) / 2
  ).toBe(210)
  expect(
    Number(label.getAttribute("y")) + Number(label.getAttribute("height")) / 2
  ).toBe(70)
  fireEvent.click(remove)
  expect(deleted).toBe("wire")
  view.rerender(wire(false, true))
  fireEvent.mouseLeave(path)
  expect(screen.queryAllByRole("button")).toHaveLength(0)
  view.rerender(wire(false, true, true))
  expect(screen.getAllByRole("button")).toHaveLength(1)
  view.rerender(wire(true, true, true))
  fireEvent.mouseEnter(path)
  expect(screen.queryAllByRole("button")).toHaveLength(0)
})

function mountCanvas(graph: WorkflowGraph) {
  mockUseSession()
  const changes: WorkflowGraph[] = []
  renderPage(
    <WorkflowCanvas
      agent={{ id: "app", model_id: "m" } as Agent}
      graph={graph}
      graphRevision={1}
      onChange={(next) => changes.push(next)}
      readOnly={false}
      t={t}
      models={[]}
      knowledgeBases={[]}
      mcpServers={[]}
      tools={[]}
      agents={[]}
      runtimeStatuses={{}}
    />
  )
  return changes
}

test("multiline node editors keep native wheel scrolling while the canvas still zooms", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  graph.nodes.push(
    createWorkflowNode("variable", "Guide", 3, {
      value: Array.from({ length: 30 }, (_, i) => `Step ${i + 1}`),
    })
  )
  mountCanvas(graph)
  const value = await screen.findByLabelText("变量值")
  const prompt = screen.getByLabelText("提示词")
  function wheel(target: Element) {
    const event = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 100,
    })
    // happy-dom omits the pointer coordinates React Flow uses to center zoom.
    Object.assign(event, { clientX: 50, clientY: 50 })
    return fireEvent(target, event)
  }

  // A cancelled wheel event would prevent the browser from scrolling the text.
  expect(wheel(value)).toBe(true)
  expect(wheel(prompt)).toBe(true)
  expect(wheel(screen.getByText("Guide"))).toBe(false)
})

test("adding steps from the Start card persists the new nodes, wires and answer together", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  graph.nodes = graph.nodes.slice(0, 1)
  graph.edges = []
  const changes = mountCanvas(graph)
  const plus = await screen.findByLabelText("添加下一步")
  fireEvent.click(plus)
  fireEvent.click(screen.getByRole("button", { name: "大语言模型" }))
  await waitFor(() => expect(changes.at(-1)?.edges).toHaveLength(1))
  const added = changes.at(-1)!
  expect(added.nodes[1].data.type).toBe("llm")
  expect(added.edges[0]).toMatchObject({
    source: "start",
    target: added.nodes[1].id,
  })
  fireEvent.click(screen.getAllByLabelText("添加下一步")[1])
  fireEvent.click(screen.getByRole("button", { name: "结束节点" }))
  await waitFor(() => expect(changes.at(-1)?.edges).toHaveLength(2))
  expect(changes.at(-1)?.nodes[2].data.config.outputs).toEqual({
    result: "{{" + added.nodes[1].id + ".text}}",
  })
  expect(
    changes.every(({ nodes, edges }) => nodes.length === edges.length + 1)
  ).toBe(true)
})

test("cancelling a join leaves the original answer intact until a source is chosen", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  const other = createWorkflowNode("llm", "备选回答", 3)
  graph.nodes.push(other)
  graph.edges.push(createWorkflowEdge("start", other.id))
  const changes = mountCanvas(graph)
  const join = () => {
    fireEvent.click(screen.getAllByLabelText("添加下一步").at(-1)!)
    fireEvent.click(screen.getByRole("button", { name: "连接到结束节点" }))
  }
  await screen.findAllByLabelText("添加下一步")
  join()
  fireEvent.click(await screen.findByRole("button", { name: "取消" }))
  expect(changes.every((change) => change.edges.length === 3)).toBe(true)
  join()
  fireEvent.click(
    await screen.findByRole("button", { name: "备选回答 → 模型回复" })
  )
  await waitFor(() => expect(changes.at(-1)?.edges).toHaveLength(4))
  expect(changes.at(-1)?.nodes[2].data.config.outputs).toEqual({
    result: "{{" + other.id + ".text}}",
  })
})

test("Delete ignores open dialogs, then removes a step and its wires in one undoable edit", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  const changes = mountCanvas({
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      selected: node.id === "answer",
    })),
  })
  const undo = await screen.findByRole<HTMLButtonElement>("button", {
    name: "撤销上一步",
  })
  const dialog = render(
    <div role="dialog" data-state="open">
      <button type="button">Cancel</button>
    </div>
  )
  const cancel = screen.getByRole("button", { name: "Cancel" })
  cancel.focus()
  const key = { key: "Delete", code: "Delete" }
  await act(async () => {
    fireEvent.keyDown(cancel, key)
  })
  fireEvent.keyUp(cancel, key)
  expect(undo.disabled).toBe(true)
  expect(changes.every((change) => change.nodes.length === 3)).toBe(true)
  dialog.unmount()

  fireEvent.keyDown(document.body, key)
  await waitFor(() =>
    expect(changes.at(-1)?.nodes.map((node) => node.id)).toEqual([
      "start",
      "end",
    ])
  )
  fireEvent.keyUp(document.body, key)
  expect(changes.at(-1)?.edges).toHaveLength(0)
  fireEvent.click(undo)
  await waitFor(() => expect(changes.at(-1)).toEqual(graph))
  expect(undo.disabled).toBe(true)
})

test("undo and redo treat a connected insertion as one edit without intercepting text undo", async () => {
  const graph = createWorkflowTemplate("qa", t)!
  const changes = mountCanvas(graph)
  const undo = await screen.findByRole("button", { name: "撤销上一步" })
  expect((undo as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText("基本信息")).toBeNull()
  fireEvent.click((await screen.findAllByLabelText("添加下一步"))[0])
  expect(screen.getByText("推荐节点")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "知识检索节点" }))
  await waitFor(() => expect(changes.at(-1)?.nodes).toHaveLength(4))
  const inserted = changes.at(-1)!
  expect(inserted.edges).toHaveLength(3)
  fireEvent.keyDown(screen.getByLabelText("提示词"), {
    metaKey: true,
    key: "z",
  })
  expect(changes.at(-1)?.nodes).toHaveLength(4)
  fireEvent.click(undo)
  await waitFor(() => expect(changes.at(-1)).toEqual(graph))
  fireEvent.keyDown(window, { ctrlKey: true, key: "z", shiftKey: true })
  await waitFor(() => expect(changes.at(-1)).toEqual(inserted))
  fireEvent.keyDown(window, { metaKey: true, key: "z" })
  await waitFor(() => expect(changes.at(-1)).toEqual(graph))
  fireEvent.change(screen.getByLabelText("提示词"), {
    target: { value: "Hello" },
  })
  expect(
    (screen.getByRole("button", { name: "重做" }) as HTMLButtonElement).disabled
  ).toBe(true)
})
