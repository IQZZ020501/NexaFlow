import * as React from "react"

import type { WorkflowEdge, WorkflowNode } from "@/lib/api/workflows"

type Snapshot = { nodes: WorkflowNode[]; edges: WorkflowEdge[] }

// Keep immutable graph values, excluding selection, measurements and viewport.
function snapshot(nodes: WorkflowNode[], edges: WorkflowEdge[]): Snapshot {
  return {
    nodes: nodes.map(({ id, type, data, position }) => ({
      id,
      type,
      data,
      position,
    })),
    edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({
      id,
      source,
      target,
      sourceHandle,
      targetHandle,
    })),
  }
}

function sameGraph(a: Snapshot, b: Snapshot) {
  return (
    a.nodes.length === b.nodes.length &&
    a.edges.length === b.edges.length &&
    a.nodes.every((n, i) => {
      const other = b.nodes[i]
      return (
        n.id === other.id &&
        n.data === other.data &&
        n.position.x === other.position.x &&
        n.position.y === other.position.y
      )
    }) &&
    a.edges.every((edge, i) => {
      const other = b.edges[i]
      return (
        edge.id === other.id &&
        edge.source === other.source &&
        edge.target === other.target &&
        edge.sourceHandle === other.sourceHandle &&
        edge.targetHandle === other.targetHandle
      )
    })
  )
}

export function useWorkflowHistory(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  readOnly: boolean
) {
  const historyRef = React.useRef({
    past: [] as Snapshot[],
    present: null as Snapshot | null,
    future: [] as Snapshot[],
    field: null as Element | null,
    lastEdit: 0,
  })
  const [state, setState] = React.useState({ canUndo: false, canRedo: false })
  const refresh = React.useCallback(() => {
    const history = historyRef.current
    const canUndo = history.past.length > 0
    const canRedo = history.future.length > 0
    setState((current) =>
      current.canUndo === canUndo && current.canRedo === canRedo
        ? current
        : { canUndo, canRedo }
    )
  }, [])

  React.useLayoutEffect(() => {
    if (readOnly || nodes.some((n) => "dragging" in n && n.dragging)) return
    const history = historyRef.current
    const next = snapshot(nodes, edges)
    if (!history.present) {
      history.present = next
      return
    }
    if (sameGraph(history.present, next)) return
    const focused = document.activeElement
    const field = focused?.matches(
      "textarea, input[type=text], input:not([type])"
    )
      ? focused
      : null
    const now = Date.now()
    // Combine a burst of typing, but always keep topology edits atomic.
    if (
      !field ||
      field !== history.field ||
      now - history.lastEdit > 750 ||
      history.present.nodes.length !== nodes.length ||
      history.present.edges.length !== edges.length
    ) {
      history.past.push(history.present)
      if (history.past.length > 50) history.past.shift()
    }
    history.present = next
    history.future = []
    history.field = field
    history.lastEdit = now
    refresh()
  }, [nodes, edges, readOnly, refresh])

  const acceptSaved = React.useCallback((saved: Snapshot) => {
    const history = historyRef.current
    history.present = snapshot(saved.nodes, saved.edges)
    history.field = null
  }, [])

  const travel = React.useCallback(
    (direction: "undo" | "redo") => {
      const history = historyRef.current
      if (readOnly || !history.present) return
      const undo = direction === "undo"
      const next = (undo ? history.past : history.future).pop()
      if (!next) return
      const destination = undo ? history.future : history.past
      destination.push(history.present)
      history.present = next
      history.field = null
      refresh()
      return next
    },
    [readOnly, refresh]
  )

  return { ...state, travel, acceptSaved }
}
