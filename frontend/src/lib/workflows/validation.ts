import type { TFunction } from "@/i18n"
import { ApiError } from "@/lib/api-client"
import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNodeData,
} from "@/lib/api/workflows"
import { WORKFLOW_START_GLOBALS, upstreamWorkflowNodes } from "./graph"

const globalSources = new Set([
  "global",
  ...WORKFLOW_START_GLOBALS.map(({ value }) => value),
])

function incomingEdges(edges: WorkflowEdge[]) {
  const parents = new Map<string, string[]>()
  for (const { source, target } of edges) {
    const sources = parents.get(target) ?? []
    sources.push(source)
    parents.set(target, sources)
  }
  return parents
}

// The starting node belongs to its own ancestors only when it is in a loop.
function ancestors(parents: Map<string, string[]>, id: string) {
  const visited = new Set(parents.get(id))
  for (const parent of visited) {
    for (const source of parents.get(parent) ?? []) visited.add(source)
  }
  return visited
}

export function wouldCreateCycle(
  edges: WorkflowEdge[],
  source: string,
  target: string
) {
  return (
    source === target || ancestors(incomingEdges(edges), source).has(target)
  )
}

export function hasMissingSource(
  { type, config }: WorkflowNodeData,
  upstream: Set<string>,
  nodeIds: Set<string>
) {
  const missing = (id: string) =>
    !globalSources.has(id) &&
    !(type === "form-node" && id === "form") &&
    (!upstream.has(id) || !nodeIds.has(id))

  // Mirror the engine's reference syntax. Leave arbitrary Jinja to the server.
  function invalid(value: unknown): boolean {
    if (typeof value === "string") {
      for (const [, id] of value.matchAll(
        /{{\s*([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_.-]+)?\s*}}/g
      )) {
        if (missing(id)) return true
      }
    } else if (value && typeof value === "object") {
      return Object.values(value).some(invalid)
    }
    return false
  }

  if (invalid(config)) return true
  if (
    type === "reply-node" &&
    config.reply_type === "referencing" &&
    Array.isArray(config.fields)
  ) {
    return missing(config.fields[0][0])
  }
  if (type === "condition" && Array.isArray(config.branch)) {
    for (const branch of config.branch) {
      if (!Array.isArray(branch?.conditions)) continue
      for (const rule of branch.conditions) {
        if (Array.isArray(rule?.field) && missing(rule.field[0])) return true
      }
    }
  }
  return false
}

export function workflowBranchHandles({
  type,
  config,
}: WorkflowNodeData): string[] | null {
  if (type === "condition") {
    // Legacy conditions have two fixed handles and no branch array.
    return Array.isArray(config.branch)
      ? config.branch.map((branch) =>
          typeof branch?.id === "string" ? branch.id : ""
        )
      : ["true", "false"]
  }
  if (type === "classifier") {
    if (!Array.isArray(config.classes) || !config.classes.length) return []
    const fallback = config.default_handle ?? "default"
    return [
      ...config.classes.map((item) =>
        typeof item?.handle === "string" ? item.handle : ""
      ),
      typeof fallback === "string" ? fallback : "",
    ]
  }
  return null
}

export function failureOptions({ type, config }: WorkflowNodeData) {
  const enabled = ["llm", "knowledge", "reranker-node", "http"].includes(type)
  const hasTools =
    type === "llm" &&
    (config.mcp_enable === true ||
      [config.tools, config.skills, config.capability_tools].some(
        (v) => Array.isArray(v) && v.length
      ))
  return {
    enabled,
    hasTools,
    branch: enabled && config.error_branch === true,
    canRetry:
      enabled &&
      !hasTools &&
      (type !== "http" || (config.method ?? "GET") === "GET"),
  }
}

function configurationError({ type, config }: WorkflowNodeData, t: TFunction) {
  switch (type) {
    case "http":
      if (
        typeof config.url !== "string" ||
        !/^https?:\/\/[a-z0-9.-]+\.[a-z0-9-]+(?:\/[^\s?#{}\\]*)?$/.test(
          config.url
        )
      )
        return t("请填写不含参数的 HTTP 或 HTTPS 地址")
      break
    case "iteration":
      if (
        config.mode !== "repeat" &&
        !(Array.isArray(config.items) && config.items.length <= 32) &&
        !(
          typeof config.items === "string" &&
          /^{{\s*[\w.-]+\s*}}$/.test(config.items)
        )
      )
        return t("请选择数组变量或填写最多 32 项的数组")
      break
    case "iteration-end":
      if (config.value == null || config.value === "")
        return t("请设置本轮结果")
      break
    case "knowledge":
      if (
        !config.knowledge_base_id &&
        !(
          Array.isArray(config.knowledge_base_ids) &&
          config.knowledge_base_ids.some(Boolean)
        )
      )
        return t("请选择知识库")
      break
    case "llm":
      if (typeof config.prompt !== "string" || !config.prompt.trim())
        return t("请填写提示词")
      break
    case "classifier":
      if (
        Array.isArray(config.classes) &&
        config.classes.some(
          (item) => typeof item?.label !== "string" || !item.label.trim()
        )
      )
        return t("请填写分类名称")
      break
    case "reply-node":
      if (config.reply_type === "referencing") {
        if (
          !Array.isArray(config.fields) ||
          !Array.isArray(config.fields[0]) ||
          config.fields[0].length < 2
        )
          return t("选择引用变量")
      } else if (!String(config.content ?? "").trim())
        return t("请输入回复内容")
      break
    case "form-node":
      if (
        !Array.isArray(config.form_field_list) ||
        !config.form_field_list.length
      )
        return t("请添加表单字段")
      break
    case "reranker-node":
      if (!config.reranker_model_id) return t("选择重排模型")
      if (
        !Array.isArray(config.reranker_reference_list) ||
        !config.reranker_reference_list.length
      )
        return t("添加引用")
      break
    case "tool":
      if (
        !config.tool ||
        typeof config.tool !== "object" ||
        !("tool_id" in config.tool) ||
        !config.tool.tool_id ||
        !("version_id" in config.tool) ||
        !config.tool.version_id
      )
        return t(config.mcp_source_id ? "选择 MCP 操作" : "选择工具")
      break
    case "mcp":
      if (!config.server_id || !config.tool_name) return t("选择 MCP 操作")
      break
    case "end":
      // An absent result permits the engine to collect answers automatically.
      if (
        config.outputs &&
        typeof config.outputs === "object" &&
        "result" in config.outputs &&
        config.outputs.result === ""
      )
        return t("请选择返回内容")
  }
}

/** Highlight incomplete edits locally. Full graph and resource checks belong to the server. */
export function workflowNodeErrors(graph: WorkflowGraph, t: TFunction) {
  const errors: Record<string, string> = Object.create(null)
  const incoming = incomingEdges(graph.edges)
  const nodeIds = new Set(graph.nodes.map(({ id }) => id))
  const outgoing = new Map<string, (string | null | undefined)[]>()
  for (const edge of graph.edges) {
    const handles = outgoing.get(edge.source) ?? []
    handles.push(edge.sourceHandle)
    outgoing.set(edge.source, handles)
  }
  const hasLoops = graph.nodes.some(
    ({ data }) => data.type === "iteration" || data.type === "iteration-end"
  )
  const hasEnd = graph.nodes.some(({ data }) => data.type === "end")
  for (const { id, data } of graph.nodes) {
    const { type } = data
    const error = configurationError(data, t)
    const handles = outgoing.get(id) ?? []
    const expected = workflowBranchHandles(data)
    const reachable = ancestors(incoming, id)
    const sources = hasLoops
      ? upstreamWorkflowNodes(graph.nodes, graph.edges, id)
      : []
    const upstream = hasLoops ? new Set(sources.map((n) => n.id)) : reachable
    const inLoop = sources.some((n) => n.data.type === "iteration")
    const policy = failureOptions(data)
    if (reachable.has(id)) errors[id] = t("请移除循环连线")
    else if (error) errors[id] = error
    else if (type !== "start" && !incoming.has(id))
      errors[id] = t("请连接上一步")
    else if (type === "iteration-end" && !inLoop)
      errors[id] = t("请先连接循环开始节点")
    else if (type === "end" && inLoop)
      errors[id] = t("请在循环体后连接循环结束节点")
    else if (
      inLoop &&
      (["iteration", "agent", "tool", "mcp", "form-node"].includes(type) ||
        policy.hasTools ||
        (type === "http" && !policy.canRetry))
    )
      errors[id] = t("此节点不能在循环中执行")
    else if (policy.hasTools && (policy.branch || data.config.retry_count))
      errors[id] = t("请先移除工具和技能，再设置失败处理")
    else if (
      policy.branch &&
      (handles.filter((h) => h === "error").length !== 1 ||
        !handles.some((h) => !h))
    )
      errors[id] = t("请连接成功和失败两个出口")
    else if (hasMissingSource(data, upstream, nodeIds))
      errors[id] = t("请选择上游节点的变量")
    else if (expected) {
      if (
        !expected.length ||
        new Set(expected).size !== expected.length ||
        expected.some((handle) => !handle)
      )
        errors[id] = t("请检查节点配置")
      else if (
        handles.length !== expected.length ||
        expected.some((handle) => !handles.includes(handle))
      )
        errors[id] = t("请为每个分支连接一个节点")
    } else if (type !== "end" && !handles.length)
      errors[id] = t(hasEnd ? "请连接下一步" : "请添加结束节点")
  }
  return errors
}

/** Resolve only explicit node IDs or validation paths from the submitted draft. */
export function workflowErrorNode(error: unknown, graph: WorkflowGraph) {
  if (!(error instanceof ApiError) || error.status !== 422) return
  const match = /^(?:(?:Condition|Classifier|End) )?node ([\w-]+) /i.exec(
    error.message
  )
  if (match) return graph.nodes.find((node) => node.id === match[1])
  for (const { loc } of error.validationIssues) {
    const index = loc.indexOf("nodes")
    const position = loc[index + 1]
    if (index > 0 && loc[index - 1] === "graph" && typeof position === "number")
      return graph.nodes[position]
  }
}

// Focusing, panning and dragging must not clear a diagnostic. Editing the graph must.
export function sameWorkflowContent(a: WorkflowGraph, b: WorkflowGraph) {
  if (a === b) return true
  const content = (graph: WorkflowGraph) =>
    JSON.stringify([
      graph.nodes.map(({ id, data }) => [id, data.type, data.config]),
      graph.edges.map(({ source, sourceHandle, target, targetHandle }) => [
        source,
        sourceHandle,
        target,
        targetHandle,
      ]),
    ])
  return content(a) === content(b)
}
