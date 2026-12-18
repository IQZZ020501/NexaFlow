"use client"

import * as React from "react"
import "@xyflow/react/dist/style.css"
import {
  Background,
  BackgroundVariant,
  Controls,
  ControlButton,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStoreApi,
  type AriaLabelConfig,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type OnSelectionChangeParams,
} from "@xyflow/react"
import { Redo2Icon, Undo2Icon } from "lucide-react"

import { useSession } from "@/contexts/session-context"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { McpServer } from "@/lib/api/mcp"
import type { ToolDetail } from "@/lib/api/tools"
import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeData,
  WorkflowNodeExecution,
  WorkflowNodeType,
} from "@/lib/api/workflows"
import {
  WORKFLOW_BASIC_NODE_TYPES,
  availableWorkflowNodeTitle,
  createWorkflowEdge,
  createWorkflowNode,
  ensureConditionElseIfBranches,
  serializeWorkflowGraph,
  workflowNodeLabel,
} from "@/lib/workflows/graph"
import {
  applyWorkflowEdgeChanges,
  applyWorkflowNodeChanges,
  availableWorkflowNodePosition,
  persistedWorkflowViewport,
} from "@/lib/workflows/canvas"

import { useMediaQuery } from "@/lib/use-media-query"
import {
  failureOptions,
  workflowBranchHandles,
} from "@/lib/workflows/validation"
import {
  applySource,
  connectWorkflowNodes,
  insertWorkflowNode,
  wouldCreateCycle,
  type InsertionPoint,
  type SourceChoice,
} from "@/lib/workflows/connections"

import { useWorkflowHistory } from "./use-workflow-history"
import { WorkflowNodeCard } from "./workflow-node"
import { WorkflowEdgeCard } from "./workflow-edge"
import { WorkflowNodePalette } from "./workflow-node-palette"

const nodeTypes = { workflow: React.memo(WorkflowNodeCard) }
const edgeTypes = { workflow: React.memo(WorkflowEdgeCard) }
const reactFlowProOptions = { hideAttribution: true }

/** Matches the phone breakpoint (`max-sm`) used across the mobile adaptation. */
const PHONE_VIEWPORT_QUERY = "(max-width: 639px)"

/** Smallest canvas zoom at which a phone user can read a node without pinching in. */
const PHONE_MIN_VIEWPORT_ZOOM = 0.75

/**
 * Subscribes to the phone breakpoint, updating when the viewport is resized or rotated.
 *
 * @returns `true` while the viewport is narrower than the `sm` breakpoint
 */
function usePhoneViewport() {
  const [isPhone, setIsPhone] = React.useState(
    () => window.matchMedia(PHONE_VIEWPORT_QUERY).matches
  )
  React.useEffect(() => {
    const query = window.matchMedia(PHONE_VIEWPORT_QUERY)
    const update = () => setIsPhone(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  return isPhone
}

function editingOutsideCanvas(target: EventTarget | null) {
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
    ) ||
    (target instanceof Element &&
      target.closest(
        'input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
      ))
  )
}

type WorkflowCanvasProps = {
  agent: Agent
  graph: WorkflowGraph
  graphRevision: number
  models: RegisteredModel[]
  knowledgeBases: KnowledgeBase[]
  mcpServers: McpServer[]
  tools: ToolDetail[]
  skills?: AgentSkill[]
  agents: Agent[]
  runtimeStatuses: Record<string, WorkflowNodeExecution["status"]>
  nodeErrors?: Record<string, string>
  focusNode?: { id: string } | null
  isToolsLoading?: boolean
  toolsError?: string | null
  onRetryTools?: () => void
  readOnly: boolean
  onAddNodeReady?: (handler: WorkflowNodeAddHandler | null) => void
  onChange: (graph: WorkflowGraph) => void
  t: TFunction
}

type ConnectionEdit = Pick<WorkflowGraph, "nodes" | "edges"> & {
  focusId?: string
  edgeId?: string
  choice?: SourceChoice
}

export type WorkflowNodeAddHandler = (
  type: WorkflowNodeType,
  title?: string,
  config?: Record<string, unknown>
) => void

function CanvasInner(props: WorkflowCanvasProps) {
  const { screenToFlowPosition, setViewport: setFlowViewport } = useReactFlow()
  const { notify } = useSession()
  const flowStore = useStoreApi<WorkflowNode, WorkflowEdge>()
  const { onAddNodeReady, t } = props
  const [initialGraph] = React.useState(() =>
    props.readOnly ? props.graph : ensureConditionElseIfBranches(props.graph)
  )
  const [nodes, setNodes] = React.useState<WorkflowNode[]>(initialGraph.nodes)
  const [edges, setEdges] = React.useState<WorkflowEdge[]>(initialGraph.edges)
  const { canUndo, canRedo, travel, acceptSaved } = useWorkflowHistory(
    nodes,
    edges,
    props.readOnly
  )
  const isPhone = usePhoneViewport()
  const touch = useMediaQuery("(hover: none)")
  const startNodeId =
    nodes.find((node) => node.data.type === "start")?.id ?? "start"
  // A viewport saved on desktop while zoomed far out would open a phone on
  // unreadable nodes, so phones start no further out than a legible zoom.
  const [defaultViewport] = React.useState(() =>
    isPhone && props.graph.viewport.zoom < PHONE_MIN_VIEWPORT_ZOOM
      ? { ...props.graph.viewport, zoom: PHONE_MIN_VIEWPORT_ZOOM }
      : props.graph.viewport
  )
  const [viewport, setViewport] = React.useState(defaultViewport)
  const [selectedEdgeId, setSelectedEdgeId] = React.useState<string | null>(
    null
  )
  const [insertion, setInsertion] = React.useState<
    (InsertionPoint & { anchor: HTMLElement }) | null
  >(null)
  const [pending, setPending] = React.useState<ConnectionEdit | null>(null)
  const [focusRequest, setFocusRequest] = React.useState<{ id: string }>()
  const transientViewportRef = React.useRef<WorkflowGraph["viewport"] | null>(
    null
  )
  const skipInitialChangeRef = React.useRef(true)
  const onChangeRef = React.useRef(props.onChange)

  React.useEffect(() => {
    onChangeRef.current = props.onChange
  }, [props.onChange])

  React.useEffect(() => {
    if (skipInitialChangeRef.current) {
      skipInitialChangeRef.current = false
      return
    }
    onChangeRef.current(serializeWorkflowGraph(nodes, edges, viewport))
  }, [edges, nodes, viewport])

  const graphRevisionRef = React.useRef(props.graphRevision)
  React.useEffect(() => {
    if (graphRevisionRef.current === props.graphRevision) return
    graphRevisionRef.current = props.graphRevision
    const nextGraph = props.readOnly
      ? props.graph
      : ensureConditionElseIfBranches(props.graph)
    skipInitialChangeRef.current = true
    acceptSaved(nextGraph)
    setNodes(nextGraph.nodes)
    setEdges(nextGraph.edges)
    setViewport(nextGraph.viewport)
    setSelectedEdgeId(null)
    setInsertion(null)
    setPending(null)
  }, [acceptSaved, props.graph, props.graphRevision, props.readOnly])

  const stepHistory = React.useCallback(
    (direction: "undo" | "redo") => {
      const next = travel(direction)
      if (!next) return
      setNodes(next.nodes)
      setEdges(next.edges)
      setSelectedEdgeId(null)
      setInsertion(null)
      setPending(null)
    },
    [travel]
  )

  React.useEffect(() => {
    if (props.readOnly || pending || insertion) return
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        editingOutsideCanvas(event.target)
      )
        return
      const key = event.key.toLowerCase()
      if (key !== "z" && key !== "y") return
      event.preventDefault()
      stepHistory(key === "y" || event.shiftKey ? "redo" : "undo")
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [insertion, pending, props.readOnly, stepHistory])

  const addNode = React.useCallback(
    (
      type: WorkflowNodeType,
      position?: { x: number; y: number },
      title = workflowNodeLabel(type, props.t),
      config?: Record<string, unknown>,
      copyLabel?: string
    ) => {
      if (props.readOnly) return
      setNodes((current) => {
        if (
          ["start", "end"].includes(type) &&
          current.some((node) => node.data.type === type)
        )
          return current
        const node = createWorkflowNode(
          type,
          availableWorkflowNodeTitle(title, current, copyLabel),
          current.length,
          config,
          startNodeId,
          props.t
        )
        node.position = availableWorkflowNodePosition(
          position ?? node.position,
          current
        )
        return [...current, node]
      })
    },
    [props.readOnly, props.t, startNodeId]
  )

  const flowPaneRef = React.useRef<HTMLDivElement | null>(null)
  // Reveal the top of even a tall card without saving this navigation as a draft edit.
  const revealNode = React.useCallback(
    (id: string, current: WorkflowNode[]) => {
      const node = current.find((n) => n.id === id)
      const pane = flowPaneRef.current
      if (!node || !pane) return
      const zoom = Math.max(viewport.zoom, PHONE_MIN_VIEWPORT_ZOOM)
      const next = {
        x: (pane.clientWidth - 320 * zoom) / 2 - node.position.x * zoom,
        y: 40 - node.position.y * zoom,
        zoom,
      }
      transientViewportRef.current = next
      void setFlowViewport(next)
    },
    [setFlowViewport, viewport.zoom]
  )
  const focusCard = React.useCallback(
    (id: string) => {
      setFocusRequest({ id })
      revealNode(id, nodes)
    },
    [nodes, revealNode]
  )
  const lastRequest = React.useRef<WorkflowCanvasProps["focusNode"]>(null)
  React.useEffect(() => {
    if (!props.focusNode || lastRequest.current === props.focusNode) return
    lastRequest.current = props.focusNode
    focusCard(props.focusNode.id)
  }, [focusCard, props.focusNode])
  const addNodeAtCenter = React.useCallback(
    (
      type: WorkflowNodeType,
      title?: string,
      config?: Record<string, unknown>
    ) => {
      const pane = flowPaneRef.current
      if (pane) {
        const rect = pane.getBoundingClientRect()
        addNode(
          type,
          screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          }),
          title,
          config
        )
      } else {
        addNode(type, undefined, title, config)
      }
    },
    [addNode, screenToFlowPosition]
  )

  React.useEffect(() => {
    onAddNodeReady?.(addNodeAtCenter)
    return () => onAddNodeReady?.(null)
  }, [addNodeAtCenter, onAddNodeReady])

  const deleteEdge = React.useCallback((edgeId: string) => {
    setEdges((current) => current.filter((edge) => edge.id !== edgeId))
    setSelectedEdgeId((current) => (current === edgeId ? null : current))
  }, [])

  const updateNode = React.useCallback(
    (nodeId: string, update: (node: WorkflowNode) => WorkflowNode) => {
      const updateMatchingNode = (node: WorkflowNode) =>
        node.id === nodeId ? update(node) : node

      // React Flow applies controlled nodes in a passive effect. Mirror the
      // update now so ReactDOM cannot restore IME input from stale node data.
      const flowState = flowStore.getState()
      flowState.setNodes(flowState.nodes.map(updateMatchingNode))
      setNodes((current) => current.map(updateMatchingNode))
    },
    [flowStore]
  )

  const copyNode = React.useCallback(
    (nodeId: string) => {
      const source = nodes.find((node) => node.id === nodeId)
      if (!source) return
      addNode(
        source.data.type,
        { x: source.position.x + 300, y: source.position.y + 80 },
        source.data.title,
        source.data.config,
        t("副本")
      )
    },
    [addNode, nodes, t]
  )

  const deleteNode = React.useCallback(
    (nodeId: string) => {
      if (
        props.readOnly ||
        ["start", "end"].some(
          (type) => nodes.find((node) => node.id === nodeId)?.data.type === type
        )
      )
        return
      setNodes((current) => current.filter((node) => node.id !== nodeId))
      setEdges((current) =>
        current.filter(
          (edge) => edge.source !== nodeId && edge.target !== nodeId
        )
      )
    },
    [nodes, props.readOnly]
  )

  const renameNode = React.useCallback(
    (nodeId: string, title: string) => {
      if (props.readOnly) return
      updateNode(nodeId, (node) => ({ ...node, data: { ...node.data, title } }))
    },
    [props.readOnly, updateNode]
  )

  const openNext = React.useCallback(
    (source: string, sourceHandle: string | null, anchor: HTMLElement) => {
      const outgoing = edges.filter(
        (edge) =>
          edge.source === source && (edge.sourceHandle ?? null) === sourceHandle
      )
      setInsertion({
        source,
        sourceHandle,
        anchor,
        edgeId: outgoing.length === 1 ? outgoing[0].id : undefined,
      })
    },
    [edges]
  )
  // Commit the wires and the input together. Dismissing a choice leaves the graph intact.
  function commitConnection(next: ConnectionEdit, value?: string) {
    if (next.choice && value === undefined) {
      setPending(next)
      return
    }
    setPending(null)
    setNodes(
      value === undefined
        ? next.nodes
        : next.nodes.map((node) =>
            node.id === next.choice?.target ? applySource(node, value) : node
          )
    )
    setEdges(next.edges)
    setSelectedEdgeId(next.edgeId ?? null)
    if (next.focusId) revealNode(next.focusId, next.nodes)
  }

  const addConnected: WorkflowNodeAddHandler = (type, title, config) => {
    if (!insertion || props.readOnly) return
    const next = insertWorkflowNode(
      { nodes, edges },
      insertion,
      type,
      t,
      title,
      config
    )
    if (next) commitConnection(next)
  }

  const renderedNodes = React.useMemo(
    () =>
      nodes.map((node) => ({
        ...node,
        type: "workflow",
        deletable: !["start", "end"].includes(node.data.type),
        data: {
          ...node.data,
          runtimeStatus: props.runtimeStatuses[node.id],
          readOnly: props.readOnly,
          onAddNext: props.readOnly ? undefined : openNext,
          errorMessage: props.nodeErrors?.[node.id],
          onFocusError: () => focusCard(node.id),
          focusRequest: focusRequest?.id === node.id ? focusRequest : undefined,
          onCopy: copyNode,
          onDelete: deleteNode,
          onRename: renameNode,
          onUpdate: (nextData: WorkflowNodeData) => {
            const handles = workflowBranchHandles(nextData)
            if (handles?.length && handles.every(Boolean)) {
              const nextHandles = new Set(handles)
              setEdges((current) =>
                current.filter(
                  (edge) =>
                    edge.source !== node.id ||
                    nextHandles.has(String(edge.sourceHandle ?? ""))
                )
              )
            }
            if (
              failureOptions(node.data).branch &&
              !failureOptions(nextData).branch
            ) {
              setEdges((current) =>
                current.filter(
                  (edge) =>
                    edge.source !== node.id || edge.sourceHandle !== "error"
                )
              )
            }
            // Keep the canvas callbacks and previous graph out of the editable node.
            updateNode(node.id, (item) => ({
              ...item,
              data: { ...item.data, config: nextData.config },
            }))
          },
          agent: props.agent,
          models: props.models,
          knowledgeBases: props.knowledgeBases,
          mcpServers: props.mcpServers,
          tools: props.tools,
          skills: props.skills ?? [],
          agents: props.agents,
          nodes,
          edges,
        },
      })),
    [
      copyNode,
      deleteNode,
      edges,
      nodes,
      props.agent,
      props.agents,
      props.knowledgeBases,
      props.mcpServers,
      props.skills,
      props.models,
      props.readOnly,
      props.runtimeStatuses,
      props.nodeErrors,
      openNext,
      focusCard,
      focusRequest,
      props.tools,
      renameNode,
      updateNode,
    ]
  )
  const renderedEdges = React.useMemo(
    () =>
      edges.map((edge) => ({
        ...edge,
        type: "workflow",
        data: {
          deleteLabel: t("删除连线"),
          touch,
          readOnly: props.readOnly,
          onDelete: deleteEdge,
        },
        selected: edge.id === selectedEdgeId,
        interactionWidth: 28,
        ariaLabel: t("从 {source} 到 {target} 的连线", {
          source: edge.source,
          target: edge.target,
        }),
      })),
    [deleteEdge, edges, selectedEdgeId, t, props.readOnly, touch]
  )
  const handleSelectionChange = React.useCallback(
    ({ edges: selectedEdges }: OnSelectionChangeParams) => {
      const nextSelectedEdgeId = selectedEdges[0]?.id ?? null
      setSelectedEdgeId((current) =>
        current === nextSelectedEdgeId ? current : nextSelectedEdgeId
      )
    },
    []
  )
  const ariaLabelConfig = React.useMemo<Partial<AriaLabelConfig>>(() => {
    const directions: Record<string, string> = {
      left: t("左"),
      right: t("右"),
      up: t("上"),
      down: t("下"),
    }
    return {
      "node.a11yDescription.default": t(
        "按 Enter 或空格选择节点。按 Delete 删除，按 Escape 取消。"
      ),
      "node.a11yDescription.keyboardDisabled": t(
        "按 Enter 或空格选择节点，然后使用方向键移动。按 Delete 删除，按 Escape 取消。"
      ),
      "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
        t("所选节点已向 {direction} 移动。新位置：x {x}，y {y}", {
          direction: directions[direction] ?? direction,
          x,
          y,
        }),
      "edge.a11yDescription.default": t(
        "按 Enter 或空格选择连线。按 Delete 删除，按 Escape 取消。"
      ),
      "controls.ariaLabel": t("画布控件"),
      "controls.zoomIn.ariaLabel": t("放大画布"),
      "controls.zoomOut.ariaLabel": t("缩小画布"),
      "controls.fitView.ariaLabel": t("适应画布"),
      "controls.interactive.ariaLabel": t("切换画布交互"),
      "minimap.ariaLabel": t("小地图"),
      "handle.ariaLabel": t("连接点"),
    }
  }, [t])

  return (
    <div className="flex min-h-0 flex-1 border-t bg-background">
      <div className="flex min-w-0 flex-1 flex-col lg:min-h-0">
        <div
          ref={flowPaneRef}
          className="relative h-[56vh] min-h-[440px] max-sm:flex-1 lg:h-full"
        >
          <ReactFlow
            nodes={renderedNodes}
            edges={renderedEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultViewport={defaultViewport}
            ariaLabelConfig={ariaLabelConfig}
            proOptions={reactFlowProOptions}
            minZoom={0.2}
            maxZoom={2}
            panOnDrag
            zoomOnPinch
            zoomOnDoubleClick
            nodesDraggable={!props.readOnly}
            nodesConnectable={!props.readOnly}
            elementsSelectable
            onNodesChange={(changes: NodeChange[]) =>
              setNodes((current) =>
                applyWorkflowNodeChanges(current, changes, props.readOnly)
              )
            }
            onEdgesChange={(changes: EdgeChange[]) => {
              const removedIds = new Set(
                changes
                  .filter((change) => change.type === "remove")
                  .map((change) => change.id)
              )
              if (selectedEdgeId && removedIds.has(selectedEdgeId)) {
                setSelectedEdgeId(null)
              }
              setEdges((current) =>
                applyWorkflowEdgeChanges(current, changes, props.readOnly)
              )
            }}
            onConnect={(connection: Connection) => {
              if (props.readOnly) return
              const edge = createWorkflowEdge(
                connection.source,
                connection.target,
                connection.sourceHandle,
                connection.targetHandle
              )
              const next = connectWorkflowNodes({ nodes, edges }, edge, t)
              if (next) commitConnection({ ...next, edgeId: edge.id })
              else
                notify(
                  "error",
                  t(
                    wouldCreateCycle(edges, edge.source, edge.target)
                      ? "不能连接回上游节点"
                      : "此出口已连接，可在卡片右侧添加节点"
                  )
                )
            }}
            onNodeClick={() => {
              setSelectedEdgeId(null)
            }}
            onEdgeClick={(event, edge) => {
              event.stopPropagation()
              setSelectedEdgeId(edge.id)
            }}
            onPaneClick={() => {
              setSelectedEdgeId(null)
            }}
            onSelectionChange={handleSelectionChange}
            onBeforeDelete={async () =>
              !props.readOnly && !editingOutsideCanvas(document.activeElement)
            }
            deleteKeyCode={props.readOnly ? null : ["Backspace", "Delete"]}
            onMoveEnd={(_event, nextViewport) => {
              const transient = transientViewportRef.current
              transientViewportRef.current = null
              if (
                transient &&
                Math.abs(transient.x - nextViewport.x) < 0.01 &&
                Math.abs(transient.y - nextViewport.y) < 0.01 &&
                Math.abs(transient.zoom - nextViewport.zoom) < 0.001
              ) {
                return
              }
              setViewport((current) =>
                persistedWorkflowViewport(current, nextViewport, props.readOnly)
              )
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = "move"
            }}
            onDrop={(event) => {
              event.preventDefault()
              const type = event.dataTransfer.getData(
                "application/nexaflow-node"
              ) as WorkflowNodeType
              if (!WORKFLOW_BASIC_NODE_TYPES.includes(type)) return
              addNode(
                type,
                screenToFlowPosition({ x: event.clientX, y: event.clientY })
              )
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <Controls
              showInteractive={false}
              orientation="horizontal"
              position="bottom-left"
              className="overflow-hidden rounded-md !border !border-border !shadow-sm [--xy-controls-button-background-color-hover:var(--muted)] [--xy-controls-button-background-color:var(--card)] [--xy-controls-button-border-color:var(--border)] [--xy-controls-button-color-hover:var(--foreground)] [--xy-controls-button-color:var(--card-foreground)] max-sm:!mb-[calc(env(safe-area-inset-bottom)+0.375rem)] max-sm:[&>button]:!w-10"
            >
              {!props.readOnly ? (
                <>
                  <ControlButton
                    title={t("撤销上一步")}
                    aria-label={t("撤销上一步")}
                    disabled={!canUndo}
                    onClick={() => stepHistory("undo")}
                  >
                    <Undo2Icon className="!fill-none" />
                  </ControlButton>
                  <ControlButton
                    title={t("重做")}
                    aria-label={t("重做")}
                    disabled={!canRedo}
                    onClick={() => stepHistory("redo")}
                  >
                    <Redo2Icon className="!fill-none" />
                  </ControlButton>
                </>
              ) : null}
            </Controls>
            <MiniMap
              pannable
              zoomable
              className="hidden !border !bg-background sm:block"
              nodeColor="var(--muted-foreground)"
              maskColor="color-mix(in oklch, var(--background) 75%, transparent)"
            />
          </ReactFlow>
          {!props.readOnly && insertion ? (
            <WorkflowNodePalette
              anchor={insertion.anchor}
              sourceId={insertion.source}
              targetId={
                edges.find((edge) => edge.id === insertion.edgeId)?.target
              }
              inserting={Boolean(insertion.edgeId)}
              onClose={() => setInsertion(null)}
              graph={{ nodes, edges, viewport }}
              tools={props.tools}
              agents={props.agents}
              isToolsLoading={props.isToolsLoading}
              toolsError={props.toolsError}
              onRetryTools={props.onRetryTools}
              onAdd={addConnected}
              t={t}
            />
          ) : null}
          {!props.readOnly && pending?.choice ? (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setPending(null)
              }}
            >
              <DialogContent aria-describedby={undefined}>
                <DialogTitle>
                  {t("为「{name}」选择来源", { name: pending.choice.title })}
                </DialogTitle>
                <div className="grid max-h-[60svh] min-w-0 gap-2 overflow-y-auto">
                  {pending.choice.options.map(({ label, value }) => (
                    <Button
                      type="button"
                      key={value}
                      variant="outline"
                      className="h-auto justify-start text-left break-words whitespace-normal"
                      onClick={() => commitConnection(pending, value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setPending(null)}
                >
                  {t("取消")}
                </Button>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * Renders the workflow canvas with the React Flow context required by its editor features.
 *
 * @param props - Configuration and callbacks for the workflow canvas
 */
export default function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  )
}
