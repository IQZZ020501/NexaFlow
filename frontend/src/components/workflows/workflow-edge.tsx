"use client"

import * as React from "react"
import {
  BaseEdge,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from "@xyflow/react"
import { XIcon } from "lucide-react"

type WorkflowEdgeData = Record<string, unknown> & {
  deleteLabel: string
  touch: boolean
  readOnly: boolean
  onDelete: (id: string) => void
}

type InteractiveWorkflowEdge = Edge<WorkflowEdgeData, "workflow">

/**
 * Renders an interactive workflow edge with selection styling and an optional delete control.
 *
 * @param data - Controls read-only behavior and handles delete requests.
 * @returns The rendered workflow edge.
 */
export function WorkflowEdgeCard({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerStart,
  markerEnd,
  selected,
  style,
  data,
}: EdgeProps<InteractiveWorkflowEdge>) {
  const [hovered, setHovered] = React.useState(false)
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })
  const showDelete = data && !data.readOnly && (data.touch ? selected : hovered)

  return (
    <g
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <BaseEdge
        id={id}
        path={path}
        markerStart={markerStart}
        markerEnd={markerEnd}
        interactionWidth={28}
        style={{
          ...style,
          strokeWidth: selected ? 2.5 : 1.6,
        }}
      />
      {showDelete ? (
        <foreignObject
          x={labelX - 22}
          y={labelY - 22}
          width={44}
          height={44}
          className="pointer-events-none overflow-visible"
        >
          <div className="flex h-full items-center justify-center">
            <button
              type="button"
              aria-label={data.deleteLabel}
              title={data.deleteLabel}
              className="nodrag nopan pointer-events-auto flex size-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:border-destructive hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(hover:none)]:size-10"
              onClick={(event) => {
                event.stopPropagation()
                data.onDelete(id)
              }}
            >
              <XIcon className="size-3.5 [@media(hover:none)]:size-4" />
            </button>
          </div>
        </foreignObject>
      ) : null}
    </g>
  )
}
