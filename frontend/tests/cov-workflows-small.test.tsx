/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import * as React from "react"

import { useWorkflowHistory } from "@/components/workflows/use-workflow-history"
import { WorkflowCapabilityPicker } from "@/components/workflows/workflow-capability-picker"
import { WorkflowNodePalette } from "@/components/workflows/workflow-node-palette"
import { WorkflowRuntimeForm } from "@/components/workflows/workflow-runtime-form"
import type { TFunction } from "@/i18n"
import { ApiError } from "@/lib/api-client"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { Agent } from "@/lib/api/agents"
import type { ToolDetail } from "@/lib/api/tools"
import type {
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowPendingForm,
} from "@/lib/api/workflows"
import { connectWorkflowNodes } from "@/lib/workflows/connections"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"
import { createWorkflowTemplate } from "@/lib/workflows/templates"
import {
  sameWorkflowContent,
  workflowErrorNode,
  workflowNodeErrors,
} from "@/lib/workflows/validation"
import { renderPage } from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)

afterEach(() => {
  cleanup()
})

function makeTool(overrides: Partial<ToolDetail> = {}): ToolDetail {
  return {
    id: "tool-1",
    workspace_id: "ws-1",
    kind: "builtin",
    function_name: "web_search",
    display_name: "Web Search",
    description: "Search the web for results",
    current_version_id: "ver-1",
    status: "active",
    availability: "available",
    approval: "auto",
    workflow_callable: true,
    source: {
      id: "src-builtin",
      name: "Built-in",
      kind: "builtin",
      transport: null,
    },
    created_by_user_id: "u-1",
    permission: "use",
    can_view: true,
    can_use: true,
    can_manage: false,
    ...overrides,
  } as ToolDetail
}

function makeMcpTool(overrides: Partial<ToolDetail> = {}): ToolDetail {
  return makeTool({
    id: "mcp-tool-1",
    kind: "mcp",
    function_name: "mcp_lookup",
    display_name: "Lookup Item",
    description: "Lookup remote item",
    source: {
      id: "src-mcp-1",
      name: "CRM MCP",
      kind: "mcp",
      transport: "streamable_http",
    },
    ...overrides,
  })
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-1",
    workspace_id: "ws-1",
    name: "Research Bot",
    description: "Performs deep research",
    app_type: "agent",
    status: "active",
    published: true,
    publication_scope: "workspace",
    current_published_version_id: "av-1",
    model_id: "m-1",
    interaction_config: {},
    instructions: "",
    knowledge_base_ids: [],
    tools: [],
    created_by_user_id: "u-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  } as unknown as Agent
}

function makeSkill(overrides: Partial<AgentSkill> = {}): AgentSkill {
  return {
    id: "skill-1",
    workspace_id: "ws-1",
    name: "Invoice Helper",
    description: "Parses invoices",
    status: "active",
    can_use: true,
    current_published_version_id: "sv-1",
    ...overrides,
  } as unknown as AgentSkill
}

describe("WorkflowRuntimeForm coverage", () => {
  test("renders before/after prose, all field types, validation, and submits", async () => {
    const submitted: Record<string, unknown>[] = []
    const form: WorkflowPendingForm = {
      runtime_node_id: "form-1",
      content: "请填写以下信息\n{{form}}\n感谢您的配合",
      fields: [
        {
          variable: "summary",
          name: "详情描述",
          type: "textarea",
          is_required: true,
          default_value: "初始内容",
          show_default_value: true,
          optionList: [],
        },
        {
          variable: "category",
          name: "分类",
          type: "select",
          is_required: false,
          default_value: "",
          show_default_value: false,
          optionList: ["售后", "咨询"],
        },
        {
          variable: "title",
          name: "标题",
          type: "input",
          is_required: true,
          default_value: "",
          show_default_value: false,
          optionList: [],
        },
        {
          variable: "count",
          name: "数量",
          type: "number",
          is_required: false,
          default_value: 2,
          show_default_value: true,
          optionList: [],
        },
      ],
    }

    const view = renderPage(
      <WorkflowRuntimeForm
        form={form}
        submitting={false}
        onSubmit={async (data) => {
          submitted.push(data)
        }}
      />
    )

    expect(screen.getByText("请填写以下信息")).toBeTruthy()
    expect(screen.getByText("感谢您的配合")).toBeTruthy()

    const submitBtn = screen.getByRole("button", {
      name: "提交表单",
    }) as HTMLButtonElement
    // Required `title` is empty so submit should be disabled initially
    expect(submitBtn.disabled).toBe(true)

    const textarea = view.container.querySelector(
      'textarea[name="summary"]'
    ) as HTMLTextAreaElement
    expect(textarea.value).toBe("初始内容")
    fireEvent.change(textarea, { target: { value: "更新后的详情" } })

    const titleInput = view.container.querySelector(
      'input[name="title"]'
    ) as HTMLInputElement
    fireEvent.change(titleInput, { target: { value: "工单标题" } })

    const countInput = view.container.querySelector(
      'input[name="count"]'
    ) as HTMLInputElement
    expect(countInput.type).toBe("number")
    fireEvent.change(countInput, { target: { value: "5" } })

    const selectTrigger = screen.getByRole("button", { name: "分类" })
    fireEvent.pointerDown(selectTrigger)
    fireEvent.click(selectTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "售后" }))

    expect(submitBtn.disabled).toBe(false)
    fireEvent.click(submitBtn)
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toEqual({
      summary: "更新后的详情",
      category: "售后",
      title: "工单标题",
      count: "5",
    })

    // Render submitting=true to cover spinner & disabled state
    view.unmount()
    renderPage(
      <WorkflowRuntimeForm
        form={{ ...form, content: "{{form}}" }}
        submitting={true}
        onSubmit={async () => undefined}
      />
    )
    expect(
      (screen.getByRole("button", { name: "提交表单" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
  })
})

describe("WorkflowNodePalette coverage", () => {
  test("computes suggested nodes across all source/target node types", () => {
    const pairs: Array<[WorkflowNodeType, WorkflowNodeType?]> = [
      ["start", "knowledge"],
      ["start", "llm"],
      ["start", undefined],
      ["knowledge", "llm"],
      ["knowledge", undefined],
      ["iteration", undefined],
      ["http", undefined],
      ["iteration-end", undefined],
      ["classifier", undefined],
      ["condition", undefined],
      ["llm", undefined],
      ["agent", undefined],
      ["reply-node", undefined],
      ["variable", undefined],
    ]

    for (const [sourceType, targetType] of pairs) {
      cleanup()
      const nodes: WorkflowNode[] = [
        createWorkflowNode(sourceType, "Source", 0),
      ]
      nodes[0]!.id = "src-node"
      if (targetType) {
        const tgt = createWorkflowNode(targetType, "Target", 1)
        tgt.id = "tgt-node"
        nodes.push(tgt)
      }
      const graph: WorkflowGraph = { nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } }
      renderPage(
        <WorkflowNodePalette
          tools={[]}
          agents={[]}
          graph={graph}
          anchor={document.body}
          sourceId="src-node"
          targetId={targetType ? "tgt-node" : undefined}
          t={t}
          onAdd={() => undefined}
        />
      )
      expect(screen.getByText("推荐节点")).toBeTruthy()
    }
  })

  test("adds presets, searches tools and agents, adds MCP tools and agents", async () => {
    const added: Array<{
      type: WorkflowNodeType
      title?: string
      config?: Record<string, unknown>
    }> = []
    const graph = createWorkflowTemplate("qa", t)!
    const builtin = makeTool({
      id: "t-search",
      display_name: "Web Search",
      description: "Query internet",
      approval: "each_call",
    })
    const mcpTool = makeMcpTool({
      id: "t-mcp",
      source: {
        id: "mcp-crm",
        name: "CRM Suite",
        kind: "mcp",
        transport: "streamable_http",
      },
    })
    const agent = makeAgent({
      id: "a-1",
      name: "Analyst Agent",
      description: "Analyzes quarterly reports",
    })

    const { unmount } = renderPage(
      <WorkflowNodePalette
        tools={[builtin, mcpTool]}
        agents={[agent]}
        graph={graph}
        anchor={document.body}
        t={t}
        onAdd={(type, title, config) => added.push({ type, title, config })}
      />
    )

    // Click a workflow node preset ("问题优化")
    const presetBtn = screen.getByRole("button", { name: "问题优化" })
    fireEvent.click(presetBtn)
    expect(added.at(-1)?.type).toBe("llm")

    unmount()
    renderPage(
      <WorkflowNodePalette
        tools={[builtin, mcpTool]}
        agents={[agent]}
        graph={graph}
        anchor={document.body}
        t={t}
        onAdd={(type, title, config) => added.push({ type, title, config })}
      />
    )

    // Switch to Tools tab
    const toolsTab = screen.getByRole("tab", { name: "工具" })
    fireEvent.mouseDown(toolsTab)
    fireEvent.click(toolsTab)
    await screen.findByText("CRM Suite")
    expect(screen.getByText("需要逐次审批")).toBeTruthy()

    // Search inside tools tab for MCP keyword
    const searchbox = screen.getByRole("searchbox", { name: "按名称搜索" })
    fireEvent.change(searchbox, { target: { value: "MCP" } })
    expect(screen.getByRole("button", { name: "CRM Suite" })).toBeTruthy()

    // Click MCP tool group -> adds tool with mcp_source_id
    fireEvent.click(screen.getByRole("button", { name: "CRM Suite" }))
    expect(added.at(-1)).toEqual({
      type: "tool",
      title: "CRM Suite",
      config: {
        mcp_source_id: "mcp-crm",
        tool: { tool_id: "", version_id: "" },
        arguments: {},
      },
    })

    // Switch to Agents tab, search by description, and add agent
    const agentsTab = screen.getByRole("tab", { name: "Agent" })
    fireEvent.mouseDown(agentsTab)
    fireEvent.click(agentsTab)
    await screen.findByText("Analyzes quarterly reports")
    fireEvent.change(screen.getByRole("searchbox", { name: "按名称搜索" }), {
      target: { value: "quarterly" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Analyst Agent" }))
    expect(added.at(-1)).toMatchObject({
      type: "agent",
      title: "Analyst Agent",
      config: {
        agent_id: "a-1",
        agent_version_id: "av-1",
      },
    })
  })
})

describe("workflow validation & connections coverage", () => {
  test("reports configuration errors for iteration, iteration-end, tool, mcp, end, and loop constraints", () => {
    const start = createWorkflowNode("start", "开始", 0)
    start.id = "start"
    const iterBad = createWorkflowNode("iteration", "循环", 1, {
      mode: "items",
      items: "invalid",
    })
    iterBad.id = "iter-bad"
    const iterEndBad = createWorkflowNode("iteration-end", "循环结束", 2, {
      value: "",
    })
    iterEndBad.id = "iter-end-bad"
    const toolMcpUnset = createWorkflowNode("tool", "MCP工具", 3, {
      mcp_source_id: "src-1",
      tool: {},
    })
    toolMcpUnset.id = "tool-mcp"
    const toolUnset = createWorkflowNode("tool", "工具", 4, { tool: null })
    toolUnset.id = "tool-none"
    const mcpUnset = createWorkflowNode("mcp", "MCP", 5, {
      server_id: "",
      tool_name: "",
    })
    mcpUnset.id = "mcp-none"
    const endEmpty = createWorkflowNode("end", "结束", 6, {
      outputs: { result: "" },
    })
    endEmpty.id = "end-empty"

    const graph: WorkflowGraph = {
      nodes: [
        start,
        iterBad,
        iterEndBad,
        toolMcpUnset,
        toolUnset,
        mcpUnset,
        endEmpty,
      ],
      edges: [
        createWorkflowEdge("start", "iter-bad"),
        createWorkflowEdge("iter-bad", "iter-end-bad"),
        createWorkflowEdge("start", "tool-mcp"),
        createWorkflowEdge("start", "tool-none"),
        createWorkflowEdge("start", "mcp-none"),
        createWorkflowEdge("start", "end-empty"),
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    }

    const errors = workflowNodeErrors(graph, t)
    expect(errors["iter-bad"]).toBe("请选择数组变量或填写最多 32 项的数组")
    expect(errors["iter-end-bad"]).toBe("请设置本轮结果")
    expect(errors["tool-mcp"]).toBe("选择 MCP 操作")
    expect(errors["tool-none"]).toBe("选择工具")
    expect(errors["mcp-none"]).toBe("选择 MCP 操作")
    expect(errors["end-empty"]).toBe("请选择返回内容")
  })

  test("reports loop placement, error branch, and missing-end errors", () => {
    const start = createWorkflowNode("start", "开始", 0)
    start.id = "start"
    const orphanIterEnd = createWorkflowNode("iteration-end", "孤立循环结束", 1, {
      value: "{{start.question}}",
    })
    orphanIterEnd.id = "orphan-ie"
    const iter = createWorkflowNode("iteration", "循环开始", 2, {
      mode: "repeat",
      count: 2,
    })
    iter.id = "iter"
    const postHttp = createWorkflowNode("http", "POST请求", 3, {
      url: "https://example.com/api",
      method: "POST",
    })
    postHttp.id = "post-http"
    const innerEnd = createWorkflowNode("end", "循环内结束", 4, {
      outputs: { result: "{{start.question}}" },
    })
    innerEnd.id = "inner-end"
    const llmWithToolsAndRetry = createWorkflowNode("llm", "带工具重试", 5, {
      prompt: "hi",
      mcp_enable: true,
      retry_count: 2,
    })
    llmWithToolsAndRetry.id = "llm-tools-retry"
    const llmErrorBranch = createWorkflowNode("llm", "缺失败口", 6, {
      prompt: "hi",
      error_branch: true,
    })
    llmErrorBranch.id = "llm-err"
    const badCondition = createWorkflowNode("condition", "坏条件", 7, {
      branch: [
        { id: "dup", conditions: [] },
        { id: "dup", conditions: [] },
      ],
    })
    badCondition.id = "bad-cond"

    const graph: WorkflowGraph = {
      nodes: [
        start,
        orphanIterEnd,
        iter,
        postHttp,
        innerEnd,
        llmWithToolsAndRetry,
        llmErrorBranch,
        badCondition,
      ],
      edges: [
        createWorkflowEdge("start", "orphan-ie"),
        createWorkflowEdge("start", "iter"),
        createWorkflowEdge("iter", "post-http"),
        createWorkflowEdge("post-http", "inner-end"),
        createWorkflowEdge("start", "llm-tools-retry"),
        createWorkflowEdge("start", "llm-err"),
        createWorkflowEdge("llm-err", "bad-cond"),
        createWorkflowEdge("start", "bad-cond"),
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    }

    const errors = workflowNodeErrors(graph, t)
    expect(errors["orphan-ie"]).toBe("请先连接循环开始节点")
    expect(errors["post-http"]).toBe("此节点不能在循环中执行")
    expect(errors["inner-end"]).toBe("请在循环体后连接循环结束节点")
    expect(errors["llm-tools-retry"]).toBe("请先移除工具和技能，再设置失败处理")
    expect(errors["llm-err"]).toBe("请连接成功和失败两个出口")
    expect(errors["bad-cond"]).toBe("请检查节点配置")

    // Also test error node lookup & sameWorkflowContent
    const err422 = new ApiError(422, "Condition node bad-cond invalid", [])
    expect(workflowErrorNode(err422, graph)?.id).toBe("bad-cond")
    const errLoc = new ApiError(422, "Invalid", [
      { loc: ["body", "graph", "nodes", 2], msg: "bad" },
    ])
    expect(workflowErrorNode(errLoc, graph)?.id).toBe("iter")
    expect(sameWorkflowContent(graph, graph)).toBe(true)
  })

  test("connectWorkflowNodes skips error-branch edges when suggesting target inputs", () => {
    const start = createWorkflowNode("start", "开始", 0)
    start.id = "start"
    const risky = createWorkflowNode("llm", "可能失败", 1, {
      prompt: "{{start.question}}",
      error_branch: true,
    })
    risky.id = "risky"
    const fallback = createWorkflowNode("llm", "兜底", 2, {
      prompt: "{{start.question}}",
    })
    fallback.id = "fallback"

    const flow = {
      nodes: [start, risky, fallback],
      edges: [createWorkflowEdge("start", "risky")],
    }
    const connected = connectWorkflowNodes(
      flow,
      createWorkflowEdge("risky", "fallback", "error"),
      t
    )
    expect(connected).not.toBeNull()
    // Because the edge uses sourceHandle "error", risky is skipped as a source option
    // so fallback keeps its original prompt without switching to {{risky.text}}.
    const updatedFallback = connected!.nodes.find((n) => n.id === "fallback")!
    expect(updatedFallback.data.config.prompt).toBe("{{start.question}}")
  })
})

describe("WorkflowCapabilityPicker coverage", () => {
  test("shows unavailable skills, searches catalog, removes disabled selected tools, and toggles skills", async () => {
    const changes: Array<{
      tools: Array<{ tool_id: string; version_id: string }>
      skills: Array<{ skill_id: string; version_id: string }>
    }> = []

    const disabledTool = makeMcpTool({
      id: "mcp-disabled",
      status: "disabled",
      availability: "unavailable",
      can_use: false,
      source: {
        id: "src-disabled",
        name: "Disabled MCP",
        kind: "mcp",
        transport: "streamable_http",
      },
    })
    const activeTool = makeMcpTool({
      id: "mcp-active",
      approval: "each_call",
      source: {
        id: "src-active",
        name: "Active MCP",
        kind: "mcp",
        transport: "streamable_http",
      },
    })
    const unavailableSkill = makeSkill({
      id: "sk-unavail",
      name: "Broken Skill",
      can_use: false,
      current_published_version_id: "sv-old",
    })
    const unpublishedSkill = makeSkill({
      id: "sk-unpub",
      name: "Draft Skill",
      description: "Not published yet",
      current_published_version_id: null,
    })
    const goodSkill = makeSkill({
      id: "sk-good",
      name: "Good Skill",
      description: "Ready to use",
    })

    renderPage(
      <WorkflowCapabilityPicker
        tools={[disabledTool, activeTool]}
        skills={[unavailableSkill, unpublishedSkill, goodSkill]}
        value={{
          tools: [{ tool_id: "mcp-disabled", version_id: "ver-1" }],
          skills: [
            { skill_id: "sk-unavail", version_id: "sv-old" },
            { skill_id: "sk-good", version_id: "sv-1" },
          ],
        }}
        readOnly={false}
        onChange={(next) => changes.push(next)}
        t={t}
      />
    )

    // Both unavailable tool and unavailable skill render "不可用"
    expect(screen.getAllByText("不可用").length).toBeGreaterThanOrEqual(2)

    // Open picker dialog
    fireEvent.click(screen.getByRole("button", { name: "添加工具和技能" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.wheel(dialog)
    fireEvent.pointerDown(dialog)

    // Unpublished skill displays "未发布"
    expect(screen.getByText("未发布")).toBeTruthy()
    expect(screen.getByText("需要逐次审批")).toBeTruthy()

    // Search inside dialog
    const searchInput = screen.getByLabelText("搜索工具或技能")
    fireEvent.change(searchInput, { target: { value: "Disabled" } })
    // Disabled but already-selected MCP group shows inline remove button inside dialog
    const removeButtons = screen.getAllByRole("button", {
      name: "移除 Disabled MCP",
    })
    fireEvent.click(removeButtons.at(-1)!)
    expect(changes.at(-1)?.tools).toEqual([])

    // Clear search, switch to skills category, uncheck Good Skill
    fireEvent.change(searchInput, { target: { value: "" } })
    fireEvent.click(screen.getByRole("button", { name: "技能" }))
    const goodCheckbox = screen.getByRole("checkbox", { name: "Good Skill" })
    fireEvent.click(goodCheckbox)
    expect(changes.at(-1)?.skills).toEqual([
      { skill_id: "sk-unavail", version_id: "sv-old" },
    ])

    // Close dialog via Done button
    fireEvent.click(screen.getByRole("button", { name: "完成" }))
  })
})

describe("useWorkflowHistory coverage", () => {
  test("coalesces rapid text edits, caps past stack at 50, and accepts saved snapshots", () => {
    let latestApi: ReturnType<typeof useWorkflowHistory> | null = null
    let setNodesExternal: React.Dispatch<React.SetStateAction<WorkflowNode[]>>

    function Harness({
      initialNodes,
      initialEdges,
    }: {
      initialNodes: WorkflowNode[]
      initialEdges: WorkflowEdge[]
    }) {
      const [nodes, setNodes] = React.useState(initialNodes)
      setNodesExternal = setNodes
      const api = useWorkflowHistory(nodes, initialEdges, false)
      latestApi = api
      return (
        <div>
          <input type="text" aria-label="editor" />
          <span data-testid="can-undo">{String(api.canUndo)}</span>
        </div>
      )
    }

    const n0 = createWorkflowNode("llm", "Step", 0, { prompt: "v0" })
    n0.id = "n1"
    render(<Harness initialNodes={[n0]} initialEdges={[]} />)

    const input = screen.getByLabelText("editor") as HTMLInputElement
    input.focus()

    // Rapid edits while focused on text input coalesce into 1 undo step
    act(() => {
      setNodesExternal([{ ...n0, data: { ...n0.data, config: { prompt: "v1" } } }])
    })
    act(() => {
      setNodesExternal([{ ...n0, data: { ...n0.data, config: { prompt: "v2" } } }])
    })
    expect(latestApi!.canUndo).toBe(true)

    // Blur so each subsequent edit creates a distinct history entry, pushing past > 50
    input.blur()
    for (let i = 3; i <= 60; i++) {
      act(() => {
        setNodesExternal([
          { ...n0, data: { ...n0.data, config: { prompt: `v${i}` } } },
        ])
      })
    }

    // Undo should work at most 50 times (capped)
    let undoCount = 0
    while (latestApi!.canUndo) {
      act(() => {
        latestApi!.travel("undo")
      })
      undoCount++
      if (undoCount > 55) break
    }
    expect(undoCount).toBe(50)

    // acceptSaved updates present snapshot cleanly
    act(() => {
      latestApi!.acceptSaved({
        nodes: [{ ...n0, data: { ...n0.data, config: { prompt: "saved" } } }],
        edges: [],
      })
    })
    expect(latestApi!.canRedo).toBe(true)
  })
})
