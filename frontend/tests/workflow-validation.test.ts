import { expect, test } from "bun:test"
import type { TFunction } from "@/i18n"
import { ApiError } from "@/lib/api-client"
import type { WorkflowGraph, WorkflowNodeType } from "@/lib/api/workflows"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"
import {
  sameWorkflowContent,
  workflowErrorNode,
  workflowNodeErrors,
} from "@/lib/workflows/validation"

const t: TFunction = (key) => key

function makeGraph(type: WorkflowNodeType): WorkflowGraph {
  const start = createWorkflowNode("start", "Start", 0)
  start.id = "start"
  const step = createWorkflowNode(type, "Step", 1)
  const end = createWorkflowNode("end", "End", 2, { outputs: {} })
  return {
    nodes: [start, step, end],
    edges: [
      createWorkflowEdge(start.id, step.id),
      createWorkflowEdge(step.id, end.id),
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
}

test("node warnings follow required fields and disappear on repair", () => {
  for (const [type, message] of [
    ["knowledge", "请选择知识库"],
    ["reply-node", "请输入回复内容"],
    ["form-node", "请添加表单字段"],
    ["reranker-node", "选择重排模型"],
    ["tool", "选择工具"],
  ] as const) {
    const graph = makeGraph(type)
    expect(workflowNodeErrors(graph, t)).toEqual({
      [graph.nodes[1].id]: message,
    })
  }
  const graph = makeGraph("knowledge")
  const [, step, end] = graph.nodes
  step.data.config.knowledge_base_id = "legacy"
  expect(workflowNodeErrors(graph, t)).toEqual({})
  step.data.config = { knowledge_base_ids: ["kb"] }
  end.data.config.outputs = { result: "" }
  expect(workflowNodeErrors(graph, t)).toEqual({ [end.id]: "请选择返回内容" })
  end.data.config.outputs = { result: false }
  expect(workflowNodeErrors(graph, t)).toEqual({})
  graph.edges.pop()
  expect(workflowNodeErrors(graph, t)).toEqual({
    [step.id]: "请连接下一步",
    [end.id]: "请连接上一步",
  })
  graph.nodes.pop()
  expect(workflowNodeErrors(graph, t)[step.id]).toBe("请添加结束节点")
})

test("branch exits require exactly one connection per handle including the fallback", () => {
  for (const type of ["classifier", "condition"] as const) {
    const graph = makeGraph(type)
    const [, step, end] = graph.nodes
    const handles =
      type === "condition" ? ["true", "false"] : ["one", "default"]
    step.data.config =
      type === "condition"
        ? { left: "{{start.question}}" }
        : { classes: [{ handle: "one", label: "One" }] }
    graph.edges.pop()
    for (const handle of handles) {
      expect(workflowNodeErrors(graph, t)[step.id]).toBe(
        "请为每个分支连接一个节点"
      )
      graph.edges.push(createWorkflowEdge(step.id, end.id, handle))
    }
    expect(workflowNodeErrors(graph, t)).toEqual({})
    graph.edges.push(createWorkflowEdge(step.id, end.id, handles[0]))
    expect(workflowNodeErrors(graph, t)[step.id]).toBe(
      "请为每个分支连接一个节点"
    )
  }
})

test("partially configured cards point to their next required input", () => {
  for (const [type, config, message] of [
    ["llm", { prompt: "" }, "请填写提示词"],
    ["llm", { prompt: " \n\t" }, "请填写提示词"],
    [
      "classifier",
      { classes: [{ handle: "a", label: "  " }] },
      "请填写分类名称",
    ],
    ["classifier", { classes: [{ handle: "a" }] }, "请填写分类名称"],
    ["tool", { mcp_source_id: "mcp" }, "选择 MCP 操作"],
    ["reply-node", { reply_type: "referencing" }, "选择引用变量"],
    ["reranker-node", { reranker_model_id: "model" }, "添加引用"],
    [
      "condition",
      { branch: [{ id: "yes" }, { id: "no" }] },
      "请为每个分支连接一个节点",
    ],
    [
      "classifier",
      { classes: [{ handle: "default", label: "One" }] },
      "请检查节点配置",
    ],
  ] as const) {
    const graph = makeGraph(type)
    const step = graph.nodes[1]
    step.data.config = config
    expect(workflowNodeErrors(graph, t)[step.id]).toBe(message)
  }
})

test("cycles only flag nodes in the loop, including a self-loop", () => {
  const graph = makeGraph("llm")
  const [, step, end] = graph.nodes
  const next = createWorkflowNode("llm", "Next", 3)
  graph.nodes.push(next)
  graph.edges.push(
    createWorkflowEdge(step.id, next.id),
    createWorkflowEdge(next.id, end.id)
  )
  expect(workflowNodeErrors(graph, t)).toEqual({})
  graph.edges.push(createWorkflowEdge(next.id, step.id))
  expect(workflowNodeErrors(graph, t)).toEqual({
    [step.id]: "请移除循环连线",
    [next.id]: "请移除循环连线",
  })
  graph.edges.pop()
  graph.edges.push(createWorkflowEdge(step.id, step.id))
  expect(workflowNodeErrors(graph, t)).toEqual({ [step.id]: "请移除循环连线" })
})

test("reference checks follow the graph, including nested values, globals and forms", () => {
  const graph = makeGraph("llm")
  const [, step, end] = graph.nodes
  step.data.config.system_prompt =
    "Hi {{time}} {{global.history_context}} {{ chat_id }} {{start_time}}"
  end.data.config.outputs = {
    list: ["{{ start.question }}", { answer: `{{${step.id}.text}}` }],
  }
  expect(workflowNodeErrors(graph, t)).toEqual({})
  step.data.config.prompt = `Question {{start.question}} {{${end.id}.result}}`
  end.data.config.outputs = {
    list: [{ answer: "Hi {{ missing-node.results.0.text }}" }],
  }
  expect(workflowNodeErrors(graph, t)).toEqual({
    [step.id]: "请选择上游节点的变量",
    [end.id]: "请选择上游节点的变量",
  })
  const form = makeGraph("form-node")
  form.nodes[1].data.config.form_field_list = [{ name: "input" }]
  expect(workflowNodeErrors(form, t)).toEqual({})
})

test("legacy conditions, branch fields and referencing replies require an upstream node", () => {
  const graph = makeGraph("condition")
  const [, step, end] = graph.nodes
  graph.edges = [
    graph.edges[0],
    createWorkflowEdge(step.id, end.id, "true"),
    createWorkflowEdge(step.id, end.id, "false"),
  ]
  const branch = [
    { id: "true", conditions: [{ field: ["removed", "text"] }] },
    { id: "false", conditions: [] },
  ]
  for (const config of [{ left: "{{ removed.text }}" }, { branch }]) {
    step.data.config = config
    expect(workflowNodeErrors(graph, t)[step.id]).toBe("请选择上游节点的变量")
  }
  branch[0].conditions[0].field = ["global", "time"]
  expect(workflowNodeErrors(graph, t)).toEqual({})
  const reply = makeGraph("reply-node")
  const config = {
    reply_type: "referencing",
    fields: [["removed", "text"], "Reply"],
  }
  reply.nodes[1].data.config = config
  expect(workflowNodeErrors(reply, t)[reply.nodes[1].id]).toBe(
    "请选择上游节点的变量"
  )
  config.fields[0] = ["start", "question"]
  expect(workflowNodeErrors(reply, t)).toEqual({})
})

test("server validation locates only the offending node in the submitted draft", () => {
  const graph = makeGraph("llm")
  const [, step, end] = graph.nodes
  const error = new ApiError(
    422,
    `Node ${step.id} references non-upstream node ${end.id}.`
  )
  expect(workflowErrorNode(error, graph)).toBe(step)
  expect(
    workflowErrorNode(
      new ApiError(422, `End node ${end.id} output names are invalid.`),
      graph
    )
  ).toBe(end)
  expect(
    workflowErrorNode(
      new ApiError(422, "", [
        { loc: ["body", "graph", "nodes", 1, "data"], msg: "Invalid" },
      ]),
      graph
    )
  ).toBe(step)
  expect(
    workflowErrorNode(new ApiError(403, error.message), graph)
  ).toBeUndefined()
  expect(
    workflowErrorNode(
      new ApiError(422, "Node missing has invalid tool configuration."),
      graph
    )
  ).toBeUndefined()
  const live = structuredClone(graph)
  live.viewport.zoom = 2
  live.nodes[1].position.x += 10
  live.edges[0].targetHandle = null
  expect(sameWorkflowContent(graph, live)).toBe(true)
  live.nodes[1].data.config.prompt = "new"
  expect(sameWorkflowContent(graph, live)).toBe(false)
})
