import { expect, test } from "bun:test"
import type { TFunction } from "@/i18n"
import type { WorkflowGraph } from "@/lib/api/workflows"
import {
  applySource,
  connectWorkflowNodes,
  insertWorkflowNode,
  wouldCreateCycle,
} from "@/lib/workflows/connections"
import {
  createWorkflowEdge,
  createWorkflowNode,
  knowledgePrompt,
  removeWorkflowNode,
} from "@/lib/workflows/graph"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import { workflowNodeErrors } from "@/lib/workflows/validation"
import { translate } from "./helpers/translations"

const t: TFunction = (key) => key

function initial() {
  const start = createWorkflowNode("start", "Start", 0)
  start.id = "entry"
  return {
    nodes: [start],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  } satisfies WorkflowGraph
}

test("adding consecutive steps uses the actual start id, lookup data and model answer", () => {
  const blank = initial()
  const search = insertWorkflowNode(blank, { source: "entry" }, "knowledge", t)!
  const answer = insertWorkflowNode(
    search,
    { source: search.focusId },
    "llm",
    t
  )!
  const done = insertWorkflowNode(answer, { source: answer.focusId }, "end", t)!
  expect(done.nodes[1].data.config.query).toBe("{{entry.question}}")
  expect(done.nodes[2].data.config.prompt).toBe(
    knowledgePrompt(search.focusId, "entry", t)
  )
  expect(done.nodes[3].data.config.outputs).toEqual({
    result: "{{" + answer.focusId + ".text}}",
  })
  expect(done.edges.map((e) => [e.source, e.target])).toEqual([
    ["entry", search.focusId],
    [search.focusId, answer.focusId],
    [answer.focusId, done.focusId],
  ])
  expect(blank.nodes.length).toBe(1)
  expect(
    insertWorkflowNode(done, { source: done.focusId }, "llm", t)
  ).toBeNull()
  expect(
    insertWorkflowNode(done, { source: answer.focusId }, "end", t)
  ).toBeNull()
  expect(
    insertWorkflowNode(done, { source: answer.focusId }, "start", t)
  ).toBeNull()
})

test("inserting in a chain keeps an editable custom prompt or mapping and separates cards", () => {
  const graph = createWorkflowTemplate("qa", t)!
  const wire = graph.edges[0]
  const point = { source: wire.source, edgeId: wire.id }
  const inserted = insertWorkflowNode(graph, point, "knowledge", t)!
  expect(inserted.nodes[1].data.config.prompt).toContain(
    "{{" + inserted.focusId + ".data}}"
  )
  expect(inserted.edges.some((e) => e.id === wire.id)).toBe(false)
  expect(inserted.edges).toContainEqual(graph.edges[1])
  expect(inserted.nodes[1].position.x).toBeGreaterThan(
    inserted.nodes[3].position.x + 320
  )
  expect(graph.nodes[1].data.config.prompt).toBe("{{start.question}}")
  graph.nodes[1].data.config.prompt = "custom {{start.question}}"
  const another = insertWorkflowNode(graph, point, "knowledge", t)!
  expect(another.nodes[1].data.config.prompt).toBe("custom {{start.question}}")
  const endPoint = { source: "answer", edgeId: graph.edges[1].id }
  const lookup = insertWorkflowNode(graph, endPoint, "knowledge", t)!
  expect(lookup.nodes[2].data.config.outputs).toEqual({
    result: "{{answer.text}}",
  })
  const reply = insertWorkflowNode(graph, endPoint, "reply-node", t)!
  expect(reply.nodes[2].data.config.outputs).toEqual({
    result: "{{" + reply.focusId + ".answer}}",
  })
  graph.nodes[2].data.config.outputs = {
    result: "fixed",
    extra: "{{answer.text}}",
  }
  const kept = insertWorkflowNode(graph, endPoint, "llm", t)!
  expect(kept.nodes[2].data.config.outputs).toEqual(
    graph.nodes[2].data.config.outputs
  )
  expect(insertWorkflowNode(graph, point, "end", t)).toBeNull()
  expect(
    insertWorkflowNode(graph, { ...point, edgeId: "removed" }, "knowledge", t)
  ).toBeNull()
})

test("rewiring replaces a disconnected recommendation and keeps reachable upstream references", () => {
  const graph = createWorkflowTemplate("knowledge", t, {
    id: "kb",
    embedding_model_id: null,
  })!
  const search = createWorkflowNode("knowledge", "New", 4)
  graph.nodes.push(search)
  graph.edges = graph.edges.filter((edge) => edge.target !== "answer")
  const wire = createWorkflowEdge(search.id, "answer")
  const connected = connectWorkflowNodes(graph, wire, t)!
  expect(connected.nodes[2].data.config.prompt).toBe(
    knowledgePrompt(search.id, "start", t)
  )
  graph.edges.push(createWorkflowEdge("search", search.id))
  expect(
    connectWorkflowNodes(graph, wire, t)!.nodes[2].data.config.prompt
  ).toBe(knowledgePrompt("search", "start", t))
  graph.edges = graph.edges.filter((edge) => edge.target !== "end")
  const reply = createWorkflowNode("reply-node", "Reply", 5)
  graph.nodes.push(reply)
  const next = connectWorkflowNodes(
    graph,
    createWorkflowEdge(reply.id, "end"),
    t
  )!
  expect(next.nodes[3].data.config.outputs).toEqual({
    result: "{{" + reply.id + ".answer}}",
  })
})

test("reconnecting a deleted model repairs generated input but leaves custom prompts untouched", () => {
  for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
    const t: TFunction = (key, values) => translate(language, key, values)
    const qa = createWorkflowTemplate("qa", t)!
    const graph = insertWorkflowNode(
      qa,
      { source: "answer", edgeId: qa.edges[1].id },
      "llm",
      t
    )!
    const removed = removeWorkflowNode(graph.nodes, graph.edges, "answer")
    const edge = createWorkflowEdge("start", graph.focusId)
    const step = removed.nodes.find(({ id }) => id === graph.focusId)!
    const prompt = step.data.config.prompt
    expect(prompt).toContain("{{answer.text}}")
    const repaired = connectWorkflowNodes(removed, edge, t)!
    expect(
      repaired.nodes.find(({ id }) => id === step.id)?.data.config.prompt
    ).toBe("{{start.question}}")
    expect(workflowNodeErrors({ ...qa, ...repaired }, t)).toEqual({})
    step.data.config.prompt = `Custom ${prompt}`
    const unchanged = connectWorkflowNodes(removed, edge, t)!
    expect(
      unchanged.nodes.find(({ id }) => id === step.id)?.data.config.prompt
    ).toBe(`Custom ${prompt}`)
    expect(workflowNodeErrors({ ...qa, ...unchanged }, t)[step.id]).toBe(
      t("请选择上游节点的变量")
    )
  }
})

test("connections reject loops without blocking a parallel path or an unrelated branch", () => {
  const graph = createWorkflowTemplate("knowledge", t, {
    id: "kb",
    embedding_model_id: null,
  })!
  expect(wouldCreateCycle(graph.edges, "answer", "answer")).toBe(true)
  expect(wouldCreateCycle(graph.edges, "end", "start")).toBe(true)
  expect(wouldCreateCycle(graph.edges, "answer", "search")).toBe(true)
  expect(
    connectWorkflowNodes(graph, createWorkflowEdge("answer", "search"), t)
  ).toBeNull()
  expect(wouldCreateCycle(graph.edges, "start", "answer")).toBe(false)
  expect(
    connectWorkflowNodes(graph, createWorkflowEdge("start", "answer"), t)
  ).not.toBeNull()
  expect(
    wouldCreateCycle(
      [...graph.edges, createWorkflowEdge("answer", "search")],
      "answer",
      "other"
    )
  ).toBe(false)
})

test("inserting a router wires every outlet and preserves handles when splitting just one branch", () => {
  for (const type of ["classifier", "condition"] as const) {
    const graph = createWorkflowTemplate("qa", t)!
    const edge = graph.edges[0]
    const added = insertWorkflowNode(
      graph,
      { source: edge.source, edgeId: edge.id },
      type,
      t
    )!
    const exits = added.edges.filter((e) => e.source === added.focusId)
    expect(new Set(exits.map((e) => e.sourceHandle)).size).toBe(3)
    expect(workflowNodeErrors({ ...graph, ...added }, t)).toEqual({})
    const branch = exits[0]
    const split = insertWorkflowNode(
      added,
      { source: branch.source, edgeId: branch.id },
      "llm",
      t
    )!
    expect(
      split.edges.find((e) => e.target === split.focusId)?.sourceHandle
    ).toBe(branch.sourceHandle)
    expect(split.edges).toContainEqual(exits[1])
    expect(
      split.nodes.find((node) => node.id === "answer")!.data.config.prompt
    ).toBe("{{start.question}}")
    expect(
      connectWorkflowNodes(
        split,
        createWorkflowEdge(branch.source, "end", branch.sourceHandle),
        t
      )
    ).toBeNull()
  }
})

test("a second classifier outlet adds a sibling below the first branch", () => {
  const routed = insertWorkflowNode(
    initial(),
    { source: "entry" },
    "classifier",
    (key, values) => translate("zh-Hans", key, values)
  )!
  expect(routed.nodes[1].data.config.classes).toMatchObject([
    { label: "分类 1", handle: "match" },
    { label: "分类 2", handle: "other" },
  ])
  const first = insertWorkflowNode(
    routed,
    { source: routed.focusId, sourceHandle: "match" },
    "reply-node",
    t
  )!
  const next = insertWorkflowNode(
    first,
    { source: routed.focusId, sourceHandle: "other" },
    "reply-node",
    t
  )!
  const [left, right] = next.nodes.slice(-2)
  expect(right.position.x).toBe(left.position.x)
  expect(right.position.y).toBeGreaterThan(left.position.y + 320)
})

test("manual connections infer the primary output and protect explicit selections", () => {
  for (const [type, field] of [
    ["reply-node", "answer"],
    ["agent", "result"],
    ["llm", "text"],
    ["document-extract-node", "content"],
    ["variable", "value"],
  ] as const) {
    const step = createWorkflowNode(type, "A", 1)
    const end = createWorkflowNode("end", "End", 2)
    const graph = { nodes: [step, end], edges: [] }
    const edge = createWorkflowEdge(step.id, end.id)
    const linked = connectWorkflowNodes(graph, edge, t)!
    expect(linked.nodes[1].data.config.outputs).toEqual({
      result: "{{" + step.id + "." + field + "}}",
    })
    expect(connectWorkflowNodes(linked, edge, t)).toBeNull()
    end.data.config.outputs = {}
    expect(connectWorkflowNodes(graph, edge, t)!.nodes[1]).toBe(end)
  }
})

test("joins offer a choice, reuse the end, and can collect only executed replies", () => {
  const blank = initial()
  const left = insertWorkflowNode(blank, { source: "entry" }, "llm", t)!
  const right = insertWorkflowNode(left, { source: "entry" }, "llm", t)!
  expect(right.nodes[2].data.title).toBe("大语言模型 2")
  const first = insertWorkflowNode(right, { source: left.focusId }, "end", t)!
  const both = insertWorkflowNode(first, { source: right.focusId }, "end", t)!
  expect(both.nodes).toHaveLength(4)
  expect(both.focusId).toBe(first.focusId)
  expect(both.choice?.options.map((option) => option.value)).toEqual([
    "",
    "{{" + left.focusId + ".text}}",
    "{{" + right.focusId + ".text}}",
  ])
  const end = both.nodes[3]
  expect(applySource(end, "").data.config.outputs).toEqual({})
  expect(
    applySource(end, both.choice!.options[2].value).data.config.outputs
  ).toEqual({ result: "{{" + right.focusId + ".text}}" })
})

test("manual joins offer both search sources, names and localized input previews", () => {
  const graph = createWorkflowTemplate("knowledge", t, {
    id: "kb",
    embedding_model_id: null,
  })!
  const other = createWorkflowNode("knowledge", "Other", 3)
  graph.nodes.push(other)
  const joined = connectWorkflowNodes(
    graph,
    createWorkflowEdge(other.id, "answer"),
    t
  )!
  expect(joined.choice?.options.map((option) => option.label)).toEqual([
    "知识检索节点 → 检索结果",
    "Other → 检索结果",
  ])
  expect(
    applySource(joined.nodes[2], joined.choice!.options[1].value).data.config
      .prompt
  ).toContain("{{" + other.id + ".data}}")
})

test("the end only offers aggregation for answers included in the run result", () => {
  for (const type of ["knowledge", "llm"] as const) {
    const graph = createWorkflowTemplate("qa", t)!
    const other = createWorkflowNode(type, "B", 3)
    if (type === "llm") other.data.config.is_result = false
    graph.nodes.push(other)
    const joined = connectWorkflowNodes(
      graph,
      createWorkflowEdge(other.id, "end"),
      t
    )!
    expect(joined.choice?.options).toHaveLength(2)
    expect(joined.choice?.options.some(({ value }) => !value)).toBe(false)
  }
})

test("loop connections infer item and result fields and prevent out-of-scope references", () => {
  const start = initial()
  const array = insertWorkflowNode(
    start,
    { source: "entry" },
    "variable",
    t,
    undefined,
    { value: [1, 2] }
  )!
  const each = insertWorkflowNode(
    array,
    { source: array.focusId },
    "iteration",
    t
  )!
  expect(each.nodes.at(-1)?.data.config.items).toBe(
    `{{${array.focusId}.value}}`
  )
  const answer = insertWorkflowNode(each, { source: each.focusId }, "llm", t)!
  expect(answer.nodes.at(-1)?.data.config.prompt).toContain(
    `{{${each.focusId}.item}}`
  )
  const collect = insertWorkflowNode(
    answer,
    { source: answer.focusId },
    "iteration-end",
    t
  )!
  expect(collect.nodes.at(-1)?.data.config.value).toBe(
    `{{${answer.focusId}.text}}`
  )
  const done = insertWorkflowNode(
    collect,
    { source: collect.focusId },
    "end",
    t
  )!
  const graph = { ...start, ...done }
  expect(done.nodes.at(-1)?.data.config.outputs).toEqual({
    result: `{{${collect.focusId}.results}}`,
  })
  expect(workflowNodeErrors(graph, t)).toEqual({})
  done.nodes.at(-1)!.data.config.outputs = {
    result: `{{${answer.focusId}.text}}`,
  }
  expect(workflowNodeErrors(graph, t)[done.focusId]).toBe(
    "请选择上游节点的变量"
  )
  answer.nodes.at(-1)!.data.config.tools = [{ tool_id: "tool" }]
  expect(workflowNodeErrors(graph, t)[answer.focusId]).toBe(
    "此节点不能在循环中执行"
  )
})

test("HTTP validation checks the URL and error edge independently", () => {
  const graph = initial()
  const http = insertWorkflowNode(graph, { source: "entry" }, "http", t)!
  const end = insertWorkflowNode(http, { source: http.focusId }, "end", t)!
  const request = end.nodes[1]
  const errors = () => workflowNodeErrors({ ...graph, ...end }, t)[request.id]
  expect(errors()).toContain("HTTP")
  request.data.config = { url: "https://api.example.org", error_branch: true }
  expect(errors()).toBe("请连接成功和失败两个出口")
  end.edges.push(createWorkflowEdge(request.id, end.focusId, "error"))
  expect(errors()).toBeUndefined()
})
