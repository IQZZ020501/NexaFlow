/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { act, cleanup, screen, waitFor } from "@testing-library/react"
import * as React from "react"

import type { TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@/lib/api/workflows"
import { createWorkflowNode } from "@/lib/workflows/graph"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import { makeSession, mockUseSession, renderPage } from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)

const notifications: Array<{ type: string; msg: string }> = []
const session = makeSession({
  notify: (type: string, msg: string) => notifications.push({ type, msg }),
})
mockUseSession(session)

type CapturedFlowProps = {
  nodes: WorkflowNode[]
  edges: Array<WorkflowEdge & { selected?: boolean }>
  ariaLabelConfig?: Record<string, unknown>
  onNodesChange?: (changes: unknown[]) => void
  onEdgesChange?: (changes: unknown[]) => void
  onConnect?: (conn: {
    source: string
    target: string
    sourceHandle?: string | null
    targetHandle?: string | null
  }) => void
  onNodeClick?: (event: unknown, node: WorkflowNode) => void
  onEdgeClick?: (event: { stopPropagation: () => void }, edge: WorkflowEdge) => void
  onPaneClick?: () => void
  onSelectionChange?: (params: { nodes: WorkflowNode[]; edges: WorkflowEdge[] }) => void
  onBeforeDelete?: () => Promise<boolean>
  onMoveEnd?: (event: unknown, vp: { x: number; y: number; zoom: number }) => void
  onDragOver?: (event: {
    preventDefault: () => void
    dataTransfer: { dropEffect: string }
  }) => void
  onDrop?: (event: {
    preventDefault: () => void
    clientX: number
    clientY: number
    dataTransfer: { getData: (key: string) => string }
  }) => void
}

let capturedFlowProps: CapturedFlowProps | null = null
let storedNodes: WorkflowNode[] = []
const setViewportCalls: Array<{ x: number; y: number; zoom: number }> = []

mock.module("@xyflow/react", () => ({
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  BackgroundVariant: { Dots: "dots" },
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="rf-provider">{children}</div>
  ),
  ReactFlow: (props: CapturedFlowProps & { children?: React.ReactNode }) => {
    capturedFlowProps = props
    storedNodes = props.nodes
    return (
      <div data-testid="rf-canvas">
        {props.children}
      </div>
    )
  },
  Background: () => null,
  Controls: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ControlButton: ({
    children,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  MiniMap: () => null,
  Handle: () => null,
  BaseEdge: () => null,
  EdgeLabelRenderer: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  getBezierPath: () => ["M0,0", 0, 0],
  useReactFlow: () => ({
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x, y }),
    setViewport: (vp: { x: number; y: number; zoom: number }) => {
      setViewportCalls.push(vp)
      return Promise.resolve(true)
    },
  }),
  useReactFlowStoreApi: () => ({
    nodesStore: {
      getState: () => ({ nodes: storedNodes }),
    },
    optionsStore: {
      getState: () => ({
        setNodes: (next: WorkflowNode[]) => {
          storedNodes = next
        },
      }),
    },
  }),
}))

const { default: WorkflowCanvas } = await import(
  "@/components/workflows/workflow-canvas"
)

afterEach(() => {
  cleanup()
  capturedFlowProps = null
  notifications.length = 0
  setViewportCalls.length = 0
})

describe("WorkflowCanvas ReactFlow callbacks coverage", () => {
  test("exercises onConnect, onEdgeClick, onNodeClick, onPaneClick, onEdgesChange, onMoveEnd, onDragOver, onDrop, onSelectionChange, and node callbacks", async () => {
    const graph = createWorkflowTemplate("qa", t)!
    const extra = createWorkflowNode("variable", "变量", 3, { value: "1" })
    extra.id = "var-1"
    graph.nodes.push(extra)

    const changes: WorkflowGraph[] = []
    renderPage(
      <WorkflowCanvas
        agent={{ id: "app-1", model_id: "m-1" } as Agent}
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

    expect(capturedFlowProps).not.toBeNull()

    // 1. ariaLabelConfig live message helper
    const liveMsg = capturedFlowProps!.ariaLabelConfig?.[
      "node.a11yDescription.ariaLiveMessage"
    ] as (args: { direction: string; x: number; y: number }) => string
    expect(liveMsg({ direction: "left", x: 10, y: 20 })).toContain("左")
    expect(liveMsg({ direction: "other", x: 1, y: 2 })).toContain("other")

    // 2. onConnect valid edge: start -> var-1
    act(() => {
      capturedFlowProps!.onConnect?.({
        source: "start",
        target: "var-1",
        sourceHandle: null,
        targetHandle: null,
      })
    })
    await waitFor(() =>
      expect(changes.at(-1)?.edges.some((e) => e.target === "var-1")).toBe(true)
    )

    // 3. onConnect cycle -> notify error
    act(() => {
      capturedFlowProps!.onConnect?.({
        source: "var-1",
        target: "start",
        sourceHandle: null,
        targetHandle: null,
      })
    })
    expect(notifications.at(-1)?.msg).toBe("不能连接回上游节点")

    // 4. onConnect duplicate edge -> notify error
    act(() => {
      capturedFlowProps!.onConnect?.({
        source: "start",
        target: "var-1",
        sourceHandle: null,
        targetHandle: null,
      })
    })
    expect(notifications.at(-1)?.msg).toBe("此出口已连接，可在卡片右侧添加节点")

    // 5. onEdgeClick, onNodeClick, onPaneClick, onSelectionChange
    const edge0 = capturedFlowProps!.edges[0]!
    let stopped = false
    act(() => {
      capturedFlowProps!.onEdgeClick?.(
        { stopPropagation: () => (stopped = true) },
        edge0
      )
    })
    expect(stopped).toBe(true)
    expect(capturedFlowProps!.edges[0]?.selected).toBe(true)

    // 6. onEdgesChange with remove of selected edge clears selectedEdgeId
    const removeChanges = {
      getByType: (type: string) =>
        type === "remove" ? [{ type: "remove", id: edge0.id }] : [],
      applyTo: (edges: WorkflowEdge[]) =>
        edges.filter((e) => e.id !== edge0.id),
    }
    act(() => {
      capturedFlowProps!.onEdgesChange?.(removeChanges as unknown as unknown[])
    })
    expect(capturedFlowProps!.edges.some((e) => e.id === edge0.id)).toBe(false)

    // 7. onSelectionChange selects an edge, then onNodeClick / onPaneClick clear it
    const remainingEdge = capturedFlowProps!.edges[0]!
    act(() => {
      capturedFlowProps!.onSelectionChange?.({
        nodes: [],
        edges: [remainingEdge],
      })
    })
    expect(
      capturedFlowProps!.edges.find((e) => e.id === remainingEdge.id)?.selected
    ).toBe(true)
    act(() => {
      capturedFlowProps!.onNodeClick?.({}, capturedFlowProps!.nodes[0]!)
    })
    expect(
      capturedFlowProps!.edges.find((e) => e.id === remainingEdge.id)?.selected
    ).toBe(false)
    act(() => {
      capturedFlowProps!.onSelectionChange?.({
        nodes: [],
        edges: [remainingEdge],
      })
    })
    act(() => {
      capturedFlowProps!.onPaneClick?.()
    })
    expect(
      capturedFlowProps!.edges.find((e) => e.id === remainingEdge.id)?.selected
    ).toBe(false)

    // 8. edge data.onDelete deletes an edge directly
    const edgeToDelete = capturedFlowProps!.edges[0]! as WorkflowEdge & {
      data?: { onDelete?: (id: string) => void }
    }
    act(() => {
      edgeToDelete.data?.onDelete?.(edgeToDelete.id)
    })
    expect(capturedFlowProps!.edges.some((e) => e.id === edgeToDelete.id)).toBe(
      false
    )

    // 9. node data callbacks: onRename, onFocusError, onDelete (protected start vs normal)
    const startNode = capturedFlowProps!.nodes.find((n) => n.id === "start")!
    const varNode = capturedFlowProps!.nodes.find((n) => n.id === "var-1")!
    act(() => {
      varNode.data.onRename?.("var-1", "重命名变量")
    })
    expect(
      capturedFlowProps!.nodes.find((n) => n.id === "var-1")?.data.title
    ).toBe("重命名变量")
    act(() => {
      varNode.data.onFocusError?.()
    })
    // Transient viewport from focusCard -> onMoveEnd with matching viewport should be ignored
    const transientVp = setViewportCalls.at(-1)!
    act(() => {
      capturedFlowProps!.onMoveEnd?.({}, transientVp)
    })
    // Normal viewport move persists viewport
    act(() => {
      capturedFlowProps!.onMoveEnd?.({}, { x: 123, y: 45, zoom: 1.2 })
    })
    await waitFor(() =>
      expect(changes.at(-1)?.viewport).toEqual({ x: 123, y: 45, zoom: 1.2 })
    )

    // Deleting start is ignored
    act(() => {
      startNode.data.onDelete?.("start")
    })
    expect(capturedFlowProps!.nodes.some((n) => n.id === "start")).toBe(true)

    // 10. onDragOver + onDrop (invalid type ignored, valid type adds node)
    const dt = { dropEffect: "" }
    let prevented = false
    act(() => {
      capturedFlowProps!.onDragOver?.({
        preventDefault: () => (prevented = true),
        dataTransfer: dt,
      })
    })
    expect(prevented).toBe(true)
    expect(dt.dropEffect).toBe("move")

    const countBeforeDrop = capturedFlowProps!.nodes.length
    act(() => {
      capturedFlowProps!.onDrop?.({
        preventDefault: () => undefined,
        clientX: 100,
        clientY: 200,
        dataTransfer: { getData: () => "invalid-type" },
      })
    })
    expect(capturedFlowProps!.nodes.length).toBe(countBeforeDrop)

    act(() => {
      capturedFlowProps!.onDrop?.({
        preventDefault: () => undefined,
        clientX: 100,
        clientY: 200,
        dataTransfer: { getData: () => "http" },
      })
    })
    expect(capturedFlowProps!.nodes.length).toBe(countBeforeDrop + 1)

    // 11. onBeforeDelete
    expect(await capturedFlowProps!.onBeforeDelete?.()).toBe(true)

    // 12. onNodesChange
    act(() => {
      capturedFlowProps!.onNodesChange?.({
        applyTo: (nodes: WorkflowNode[]) =>
          nodes.map((n) =>
            n.id === "var-1" ? { ...n, position: { x: 500, y: 300 } } : n
          ),
      } as unknown as unknown[])
    })
    expect(
      capturedFlowProps!.nodes.find((n) => n.id === "var-1")?.position
    ).toEqual({ x: 500, y: 300 })
  })

  test("readOnly mode ignores onConnect and hides undo/redo buttons", () => {
    const graph = createWorkflowTemplate("qa", t)!
    renderPage(
      <WorkflowCanvas
        agent={{ id: "app-1", model_id: "m-1" } as Agent}
        graph={graph}
        graphRevision={1}
        onChange={() => undefined}
        readOnly={true}
        t={t}
        models={[]}
        knowledgeBases={[]}
        mcpServers={[]}
        tools={[]}
        agents={[]}
        runtimeStatuses={{}}
      />
    )
    expect(screen.queryByRole("button", { name: "撤销上一步" })).toBeNull()
    act(() => {
      capturedFlowProps!.onConnect?.({
        source: "start",
        target: "end",
        sourceHandle: null,
        targetHandle: null,
      })
    })
    expect(notifications).toHaveLength(0)
  })
})
