/* @jsxImportSource react */
import { describe, expect, test } from "bun:test"
import { EdgeChangeset, NodeChangeset } from "@xyflow/react"

import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from "@/lib/api/workflows"
import {
  applyWorkflowEdgeChanges,
  applyWorkflowNodeChanges,
  availableWorkflowNodePosition,
  persistedWorkflowViewport,
  workflowNodeRects,
} from "@/lib/workflows/canvas"

function node(id: string, position = { x: 0, y: 0 }): WorkflowNode {
  return {
    id,
    type: "workflow",
    position,
    data: { type: "start", title: id, config: {} },
  }
}

function edge(id: string): WorkflowEdge {
  return { id, source: "a", target: "b" }
}

type ChangeableNode = WorkflowNode & {
  selected?: boolean
  measured?: { width: number; height: number }
}
type ChangeableEdge = WorkflowEdge & { selected?: boolean }

describe("workflow canvas", () => {
  test("keeps repeated center insertion and copies clear of expanded nodes", () => {
    const nodes = [node("existing", { x: 400, y: 300 })]
    for (let index = 0; index < 5; index++) {
      const position = availableWorkflowNodePosition({ x: 400, y: 300 }, nodes)
      expect(nodes.every((other) => Math.abs(position.x - other.position.x) >= 344)).toBe(true)
      nodes.push(node(String(index), position))
    }
    const copied = availableWorkflowNodePosition({ x: 700, y: 380 }, nodes)
    expect(nodes.every((other) => Math.abs(copied.x - other.position.x) >= 344)).toBe(true)
  })
  test("derives canvas rects from measured and fallback dimensions", () => {
    const measured = {
      ...node("a"),
      measured: { width: 320, height: 200 },
    } as WorkflowNode
    const explicit = {
      ...node("b"),
      width: 240,
      height: 140,
    } as WorkflowNode
    const defaulted = node("c", { x: 10, y: 20 })

    expect(workflowNodeRects([measured, explicit, defaulted])).toEqual([
      { x: 0, y: 0, width: 320, height: 200 },
      { x: 0, y: 0, width: 240, height: 140 },
      { x: 10, y: 20, width: 256, height: 96 },
    ])
  })

  test("applies every node change when editable", () => {
    const nodes = [node("a"), node("b")]
    const updated = applyWorkflowNodeChanges(
      nodes,
      new NodeChangeset([
        { id: "a", type: "position", position: { x: 40, y: 50 } },
        { id: "b", type: "select", selected: true },
        { id: "a", type: "remove" },
      ]),
      false
    )

    expect(updated.map(({ id }) => id)).toEqual(["b"])
    expect((updated[0] as ChangeableNode).selected).toBe(true)
  })

  test("restricts read-only node changes to dimensions and selection", () => {
    const nodes = [node("a"), node("b"), node("c")]
    const updated = applyWorkflowNodeChanges(
      nodes,
      new NodeChangeset([
        { id: "a", type: "position", position: { x: 999, y: 999 } },
        { id: "b", type: "data", data: { title: "edited" } },
        { id: "b", type: "select", selected: true },
        {
          id: "c",
          type: "dimensions",
          dimensions: { width: 300, height: 150 },
        },
        { id: "a", type: "remove" },
      ]),
      true
    )

    expect(updated.map(({ id }) => id)).toEqual(["a", "b", "c"])
    expect(updated[0]?.position).toEqual({ x: 0, y: 0 })
    expect(updated[1]?.data.title).toBe("b")
    expect((updated[1] as ChangeableNode).selected).toBe(true)
    expect((updated[2] as ChangeableNode).measured).toEqual({
      width: 300,
      height: 150,
    })
  })

  test("applies every edge change when editable", () => {
    const edges = [edge("e1"), edge("e2")]
    const updated = applyWorkflowEdgeChanges(
      edges,
      new EdgeChangeset([
        { id: "e1", type: "select", selected: true },
        { id: "e2", type: "remove" },
      ]),
      false
    )

    expect(updated.map(({ id }) => id)).toEqual(["e1"])
    expect((updated[0] as ChangeableEdge).selected).toBe(true)
  })

  test("restricts read-only edge changes to selection", () => {
    const edges = [edge("e1"), edge("e2")]
    const updated = applyWorkflowEdgeChanges(
      edges,
      new EdgeChangeset([
        { id: "e1", type: "select", selected: true },
        { id: "e2", type: "remove" },
        { id: "e1", type: "update", item: { target: "c" } },
      ]),
      true
    )

    expect(updated.map(({ id }) => id)).toEqual(["e1", "e2"])
    expect(updated[0]?.target).toBe("b")
    expect((updated[0] as ChangeableEdge).selected).toBe(true)
  })

  test("persists the proposed viewport only when editable", () => {
    const current: WorkflowGraph["viewport"] = { x: 0, y: 0, zoom: 1 }
    const next: WorkflowGraph["viewport"] = { x: 100, y: 50, zoom: 0.5 }
    expect(persistedWorkflowViewport(current, next, true)).toBe(current)
    expect(persistedWorkflowViewport(current, next, false)).toBe(next)
  })
})
