/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { act, cleanup, renderHook } from "@testing-library/react"
import { useWorkflowHistory } from "@/components/workflows/use-workflow-history"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import type { WorkflowGraph } from "@/lib/api/workflows"

afterEach(cleanup)

function mountHistory() {
  const graph = createWorkflowTemplate("qa", (key) => key)!
  const hook = renderHook(
    ({ nodes, edges }: WorkflowGraph) =>
      useWorkflowHistory(nodes, edges, false),
    { initialProps: graph }
  )
  return { graph, ...hook }
}

test("a drag records just the final position and a saved copy keeps that single edit", () => {
  const { graph, result, rerender } = mountHistory()
  const move = (x: number, dragging: boolean) => ({
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.id === "answer"
        ? { ...node, position: { ...node.position, x }, dragging }
        : node
    ),
  })
  rerender(move(600, true))
  rerender(move(700, true))
  expect(result.current.canUndo).toBe(false)
  const moved = move(700, false)
  rerender(moved)
  expect(result.current.canUndo).toBe(true)
  const saved = structuredClone(moved)
  act(() => result.current.acceptSaved(saved))
  rerender(saved)
  act(() => {
    expect(result.current.travel("undo")?.nodes).toEqual(graph.nodes)
  })
  rerender(graph)
  expect(result.current.canUndo).toBe(false)
  act(() => {
    expect(result.current.travel("redo")?.nodes[1].position.x).toBe(700)
  })
})

test("node measurements and selection changes do not record edits or discard redo", () => {
  const { graph, result, rerender } = mountHistory()
  rerender({ ...graph, edges: [] })
  act(() => {
    expect(result.current.travel("undo")?.edges).toHaveLength(2)
  })
  rerender({
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      selected: true,
      measured: { width: 300, height: 200 },
    })),
    edges: graph.edges.map((edge) => ({ ...edge, selected: true })),
  })
  expect(result.current.canUndo).toBe(false)
  expect(result.current.canRedo).toBe(true)
  act(() => {
    expect(result.current.travel("redo")?.edges).toEqual([])
  })
})
