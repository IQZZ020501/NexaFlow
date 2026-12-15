import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react"

import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/lib/api/workflows"

type CanvasPosition = { x: number; y: number }
type CanvasSize = { width: number; height: number }
export type CanvasRect = CanvasPosition & CanvasSize
const CANVAS_CARD_GAP = 24

/** Keeps new, unmeasured nodes in a clear horizontal lane, including expanded editors. */
export function availableWorkflowNodePosition(
  position: CanvasPosition,
  nodes: WorkflowNode[]
) {
  const rects = workflowNodeRects(nodes).map((rect) => ({
    ...rect,
    width: Math.max(rect.width, 320),
  }))
  const isClear = (x: number) =>
    rects.every(
      (rect) =>
        x + 320 + CANVAS_CARD_GAP <= rect.x ||
        x >= rect.x + rect.width + CANVAS_CARD_GAP
    )
  if (isClear(position.x)) return position
  const x = rects
    .flatMap((rect) => [
      rect.x - 320 - CANVAS_CARD_GAP,
      rect.x + rect.width + CANVAS_CARD_GAP,
    ])
    .filter(isClear)
    .sort((a, b) => Math.abs(a - position.x) - Math.abs(b - position.x))[0]
  return { x: x ?? position.x, y: position.y }
}

/**
 * Converts workflow nodes into canvas rectangles using their positions and available dimensions.
 *
 * @param nodes - The workflow nodes to convert
 * @returns A canvas rectangle for each workflow node
 */
export function workflowNodeRects(nodes: WorkflowNode[]): CanvasRect[] {
  return nodes.map((node) => {
    const runtimeNode = node as WorkflowNode & {
      measured?: { width?: number; height?: number }
      width?: number
      height?: number
    }
    return {
      x: node.position.x,
      y: node.position.y,
      width: runtimeNode.measured?.width ?? runtimeNode.width ?? 256,
      height: runtimeNode.measured?.height ?? runtimeNode.height ?? 96,
    }
  })
}

/**
 * Applies workflow node changes, limiting read-only updates to dimensions and selection.
 *
 * @param readOnly - Whether to restrict changes to dimensions and selection updates.
 * @returns The workflow nodes after applying the permitted changes.
 */
export function applyWorkflowNodeChanges(
  nodes: WorkflowNode[],
  changes: NodeChange[],
  readOnly: boolean
) {
  const allowed = readOnly
    ? changes.filter((change) => ["dimensions", "select"].includes(change.type))
    : changes
  return applyNodeChanges(allowed, nodes) as WorkflowNode[]
}

/**
 * Applies workflow edge changes, limiting read-only updates to edge selection changes.
 *
 * @param readOnly - Whether to restrict changes to selection updates
 * @returns The updated workflow edges
 */
export function applyWorkflowEdgeChanges(
  edges: WorkflowEdge[],
  changes: EdgeChange[],
  readOnly: boolean
) {
  const allowed = readOnly
    ? changes.filter((change) => change.type === "select")
    : changes
  return applyEdgeChanges(allowed, edges) as WorkflowEdge[]
}

/**
 * Selects the viewport state to persist based on the workflow's editing mode.
 *
 * @param current - The currently persisted viewport
 * @param next - The proposed viewport
 * @param readOnly - Whether the workflow is read-only
 * @returns The current viewport when read-only, otherwise the proposed viewport
 */
export function persistedWorkflowViewport(
  current: WorkflowGraph["viewport"],
  next: WorkflowGraph["viewport"],
  readOnly: boolean
) {
  return readOnly ? current : next
}
