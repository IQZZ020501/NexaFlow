import type { TFunction, TranslationKey } from "@/i18n"
import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeType,
} from "@/lib/api/workflows"
import { workflowBranchHandles, wouldCreateCycle } from "./validation"
import { availableWorkflowNodePosition, workflowNodeRects } from "./canvas"
import {
  availableWorkflowNodeTitle,
  createWorkflowEdge,
  createWorkflowNode,
  knowledgePrompt,
  upstreamWorkflowNodes,
  workflowNodeLabel,
} from "./graph"

export { wouldCreateCycle }

type Flow = Pick<WorkflowGraph, "nodes" | "edges">
export type InsertionPoint = {
  source: string
  sourceHandle?: string | null
  edgeId?: string
}

const primaryOutputs: Partial<
  Record<WorkflowNodeType, [string, TranslationKey]>
> = {
  start: ["question", "用户问题"],
  knowledge: ["data", "检索结果"],
  llm: ["text", "模型回复"],
  "reply-node": ["answer", "回复内容"],
  "document-extract-node": ["content", "文档内容"],
  "reranker-node": ["result", "重排结果"],
  "form-node": ["result", "返回内容"],
  agent: ["result", "执行结果"],
  http: ["body", "响应内容"],
  iteration: ["item", "当前项"],
  "iteration-end": ["results", "结果列表"],
  variable: ["value", "变量值"],
  template: ["text", "模板内容"],
}

type SourceOption = {
  label: string
  value: string
}

export type SourceChoice = {
  target: string
  title: string
  options: SourceOption[]
}

export function applySource(node: WorkflowNode, value: string): WorkflowNode {
  const { data } = node
  const patch =
    data.type === "llm"
      ? { prompt: value }
      : { outputs: value ? { result: value } : {} }
  return { ...node, data: { ...data, config: { ...data.config, ...patch } } }
}

function recommendedValue(
  sourceId: string,
  primary: [string, TranslationKey],
  target: WorkflowNode,
  startId: string,
  t: TFunction
) {
  const [field, label] = primary
  const reference = `{{${sourceId}.${field}}}`
  if (target.data.type !== "llm" || field === "question") return reference
  return field === "data"
    ? knowledgePrompt(sourceId, startId, t)
    : `${t(label)}\n${reference}\n\n${t("用户问题")}\n{{${startId}.question}}`
}

function sourceOption(
  source: WorkflowNode,
  target: WorkflowNode,
  startId: string,
  t: TFunction
): SourceOption | null {
  const type = source.data.type
  const primary = primaryOutputs[type]
  if (!primary) return null
  const [, label] = primary
  const name = type === "start" ? t("开始节点") : source.data.title
  const value = recommendedValue(source.id, primary, target, startId, t)
  return { label: `${name} → ${t(label)}`, value }
}

/** Only infer values at the point of a new connection. Leave edited mappings intact. */
function suggestInput(
  flow: Flow,
  target: WorkflowNode,
  t: TFunction,
  replacedSource?: WorkflowNode
): Flow & { choice?: SourceChoice } {
  const { type, config, title } = target.data
  if (type !== "llm" && type !== "end") return flow
  const startId = flow.nodes.find((n) => n.data.type === "start")?.id ?? "start"
  const outputs = config.outputs as Record<string, unknown> | undefined
  if (
    type === "end" &&
    (!outputs || Object.keys(outputs).length !== 1 || !("result" in outputs))
  ) {
    return flow
  }
  const current = type === "llm" ? config.prompt : outputs?.result
  const sources = new Set(
    flow.edges.filter((e) => e.target === target.id).map((e) => e.source)
  )
  const direct = flow.nodes.filter((node) => sources.has(node.id))
  // A router may still feed this node directly through another outlet.
  // A reference to a step on just one branch would fail on the bypass.
  if (
    direct.length > 1 &&
    direct.some(({ data }) => workflowBranchHandles(data) !== null)
  )
    return flow
  const options: SourceOption[] = []
  for (const node of direct) {
    if (
      node.data.config.error_branch &&
      flow.edges.some(
        (e) =>
          e.source === node.id &&
          e.target === target.id &&
          e.sourceHandle === "error"
      )
    )
      continue
    const option = sourceOption(node, target, startId, t)
    if (option) options.push(option)
  }
  const initial = type === "llm" ? `{{${startId}.question}}` : ""
  const previous =
    replacedSource && sourceOption(replacedSource, target, startId, t)
  // A lookup inserted after an answer must not turn the final reply into raw search data.
  if (
    type === "end" &&
    replacedSource &&
    ["llm", "reply-node", "form-node", "agent"].includes(
      replacedSource.data.type
    ) &&
    direct.length === 1 &&
    direct[0].data.type === "knowledge"
  )
    return flow
  if (
    current !== initial &&
    current !== previous?.value &&
    !options.some((o) => o.value === current)
  ) {
    // A disconnected default can be replaced when wiring a new source. Never
    // rewrite a custom prompt, an extra mapping or a reachable upstream field.
    if (typeof current !== "string") return flow
    const ref = current.match(/{{([a-zA-Z0-9_-]+)\.(\w+)}}/)
    if (
      !ref ||
      !Object.values(primaryOutputs).some(
        (primary) =>
          primary[0] === ref[2] &&
          current === recommendedValue(ref[1], primary, target, startId, t)
      )
    )
      return flow
    const upstream = upstreamWorkflowNodes(flow.nodes, flow.edges, target.id)
    if (upstream.some(({ id }) => id === ref[1])) return flow
  }
  if (options.length > 1) {
    // Only these node types contribute to the engine's implicit result.
    if (
      type === "end" &&
      direct.every(
        ({ data }) =>
          ["llm", "reply-node", "form-node"].includes(data.type) &&
          data.config.is_result !== false
      )
    ) {
      options.unshift({ label: t("自动汇总已执行分支的回复"), value: "" })
    }
    return { ...flow, choice: { target: target.id, title, options } }
  }
  if (!options.length) return flow
  return {
    ...flow,
    nodes: flow.nodes.map((n) =>
      n.id === target.id ? applySource(n, options[0].value) : n
    ),
  }
}

export function connectWorkflowNodes(
  flow: Flow,
  edge: WorkflowEdge,
  t: TFunction
) {
  const source = flow.nodes.find((node) => node.id === edge.source)
  const target = flow.nodes.find((node) => node.id === edge.target)
  if (
    !source ||
    !target ||
    wouldCreateCycle(flow.edges, edge.source, edge.target) ||
    target.data.type === "start" ||
    source.data.type === "end"
  )
    return null
  if (
    flow.edges.some(
      (other) =>
        other.source === edge.source &&
        (other.sourceHandle ?? null) === (edge.sourceHandle ?? null) &&
        (other.target === edge.target || Boolean(edge.sourceHandle))
    )
  )
    return null
  return suggestInput(
    { nodes: flow.nodes, edges: [...flow.edges, edge] },
    target,
    t
  )
}

export function insertWorkflowNode(
  flow: Flow,
  point: InsertionPoint,
  type: WorkflowNodeType,
  t: TFunction,
  title = workflowNodeLabel(type, t),
  config?: Record<string, unknown>
) {
  const { nodes, edges } = flow
  const source = nodes.find((node) => node.id === point.source)
  if (!source || source.data.type === "end" || type === "start") return null
  const prior = edges.find((edge) => edge.id === point.edgeId)
  if (point.edgeId && (!prior || prior.source !== source.id)) return null
  const target = prior && nodes.find((node) => node.id === prior.target)
  const existingEnd = nodes.find((node) => node.data.type === "end")
  if (type === "end" && prior) return null
  if (type === "end" && existingEnd) {
    const connected = connectWorkflowNodes(
      flow,
      createWorkflowEdge(source.id, existingEnd.id, point.sourceHandle),
      t
    )
    return connected && { ...connected, focusId: existingEnd.id }
  }

  const startId = nodes.find((node) => node.data.type === "start")?.id
  const node = createWorkflowNode(
    type,
    availableWorkflowNodeTitle(title, nodes),
    nodes.length,
    config,
    startId,
    t
  )
  if (type === "iteration-end" && !config && primaryOutputs[source.data.type]) {
    node.data.config.value = `{{${source.id}.${primaryOutputs[source.data.type]![0]}}}`
  }
  if (type === "iteration" && !config) {
    const arrays: Partial<Record<WorkflowNodeType, string>> = {
      knowledge: "paragraph_list",
      "reranker-node": "result_list",
      "iteration-end": "results",
      http: "body",
      variable: "value",
    }
    const field = arrays[source.data.type]
    if (field) node.data.config.items = `{{${source.id}.${field}}}`
  }
  // Keep the existing row and make room in a tight left-to-right chain.
  const x = source.position.x + 416
  const shift =
    target && target.position.x > source.position.x
      ? Math.max(0, x + 416 - target.position.x)
      : 0
  const placed = nodes.map((other) =>
    shift && target && other.position.x >= target.position.x
      ? {
          ...other,
          position: { ...other.position, x: other.position.x + shift },
        }
      : other
  )
  const y =
    prior?.sourceHandle && target ? target.position.y : source.position.y
  if (point.sourceHandle && !prior) {
    // Keep sibling branches in one column instead of appending them after End.
    const column = workflowNodeRects(placed).filter(
      (rect) => rect.x < x + 344 && rect.x + Math.max(320, rect.width) + 24 > x
    )
    node.position = {
      x,
      y: Math.max(
        y,
        ...column.map((rect) => rect.y + Math.max(rect.height, 456) + 24)
      ),
    }
  } else {
    node.position = availableWorkflowNodePosition({ x, y }, placed)
  }
  const next = connectWorkflowNodes(
    { nodes: [...placed, node], edges: edges.filter((e) => e !== prior) },
    createWorkflowEdge(
      source.id,
      node.id,
      prior?.sourceHandle ?? point.sourceHandle
    ),
    t
  )
  if (!next) return null
  if (!prior || !target) return { ...next, focusId: node.id }
  const outgoing = (workflowBranchHandles(node.data) ?? [null]).map((handle) =>
    createWorkflowEdge(node.id, target.id, handle, prior.targetHandle)
  )
  const result = suggestInput(
    { nodes: next.nodes, edges: [...next.edges, ...outgoing] },
    target,
    t,
    source
  )
  return { ...result, focusId: node.id }
}
