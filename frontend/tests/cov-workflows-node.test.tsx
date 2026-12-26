/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { ReactFlowProvider } from "@xyflow/react"
import type { ReactElement } from "react"

import { WorkflowNodeCard } from "@/components/workflows/workflow-node"
import type { Agent } from "@/lib/api/agents"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { McpServer } from "@/lib/api/mcp"
import type { ToolDetail } from "@/lib/api/tools"
import type {
  WorkflowNode,
  WorkflowNodeData,
  WorkflowNodeType,
} from "@/lib/api/workflows"
import { mockUseSession, renderPage } from "./helpers/dom"

const WS = "ws-1"

function makeModel(
  id: string,
  name: string,
  modelType: "LLM" | "RERANKER" = "LLM"
): RegisteredModel {
  return {
    id,
    workspace_id: WS,
    name,
    provider: "deepseek",
    provider_type: "openai",
    model_type: modelType,
    model_name: `model-${id}`,
    status: "active",
    visibility: "workspace",
    credential: {},
    api_base: "",
    has_api_key: true,
    api_key_hint: "sk-…abc",
  } as unknown as RegisteredModel
}

function makeAgent(id: string, name: string): Agent {
  return {
    id,
    workspace_id: WS,
    name,
    app_type: "agent",
    status: "active",
    description: "",
    model_id: "model-1",
    current_published_version_id: "av-1",
    published: true,
    interaction_config: {},
    instructions: "",
    knowledge_base_ids: [],
    tools: [],
    created_by_user_id: "u-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as Agent
}

function makeTool(overrides: Partial<ToolDetail> = {}): ToolDetail {
  return {
    id: "tool-1",
    workspace_id: WS,
    kind: "builtin",
    function_name: "fn_tool_1",
    display_name: "Tool One",
    description: "A tool",
    current_version_id: "ver-1",
    version_id: "ver-1",
    status: "active",
    availability: "available",
    approval: "auto",
    workflow_callable: true,
    source: {
      id: "src-1",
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
  } as unknown as ToolDetail
}

function makeKb(id: string, name: string): KnowledgeBase {
  return {
    id,
    workspace_id: WS,
    name,
    description: "",
    status: "active",
    permission: "edit",
    embedding_model_id: "emb-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as KnowledgeBase
}

function makeMcpServer(id: string, name: string): McpServer {
  return {
    id,
    workspace_id: WS,
    name,
    transport: "streamable_http",
    url: "http://localhost:8000",
    tools: [
      {
        name: "search_docs",
        description: "Search docs",
        input_schema: {},
        annotations: null,
        definition_hash: "h1",
        policy_mode: "read_only",
      },
    ],
    status: "active",
    has_bearer_token: false,
    bearer_token_hint: null,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as McpServer
}

function nodeData(
  type: WorkflowNodeType,
  overrides: Partial<WorkflowNodeData> = {}
): WorkflowNodeData {
  return {
    type,
    title: `Node ${type}`,
    config: {},
    onUpdate: () => undefined,
    agent: makeAgent("wf-app", "Workflow"),
    models: [
      makeModel("model-1", "DeepSeek Chat", "LLM"),
      makeModel("rr-1", "BGE Rerank", "RERANKER"),
    ],
    knowledgeBases: [makeKb("kb-1", "Docs")],
    mcpServers: [makeMcpServer("srv-1", "Docs MCP")],
    tools: [],
    agents: [makeAgent("agent-1", "Research Agent")],
    ...overrides,
  }
}

function renderNode(
  data: WorkflowNodeData,
  { id = "node-1", selected = false }: { id?: string; selected?: boolean } = {}
) {
  const ui = (
    <ReactFlowProvider>
      <WorkflowNodeCard
        id={id}
        data={data}
        selected={selected}
        type="workflow"
        dragging={false}
        zIndex={0}
        selectable={false}
        deletable={false}
        draggable={false}
        isConnectable={false}
        positionAbsoluteX={0}
        positionAbsoluteY={0}
      />
    </ReactFlowProvider>
  ) as ReactElement
  return renderPage(ui)
}

beforeEach(() => {
  mockUseSession()
})

afterEach(() => {
  cleanup()
})

describe("WorkflowNodeCard additional coverage", () => {
  test("collapses every node type to render all nodeSummary branches and collapsed classifier handles", () => {
    const startNode: WorkflowNode = {
      id: "start",
      type: "workflow",
      position: { x: 0, y: 0 },
      data: nodeData("start", { title: "开始" }),
    }
    const cases: Array<[WorkflowNodeType, Partial<WorkflowNodeData>]> = [
      ["start", {}],
      ["end", { config: { outputs: { result: "{{start.question}}" } }, nodes: [startNode] }],
      ["llm", { config: { model_id: "model-1" } }],
      ["llm", { config: {} }],
      [
        "classifier",
        {
          config: {
            classes: [
              { label: "售后", handle: "after" },
              { label: "", handle: "blank" },
            ],
            default_handle: "default",
          },
        },
      ],
      ["knowledge", { config: { query: "{{start.question}}" }, nodes: [startNode] }],
      ["reranker-node", { config: { reranker_reference_list: ["{{kb.data}}"] } }],
      ["form-node", { config: { form_field_list: [{ variable: "a", name: "A", type: "input" }] } }],
      ["document-extract-node", { config: { document_list: "{{start.files}}" }, nodes: [startNode] }],
      ["condition", { config: {} }],
      ["reply-node", { config: { reply_type: "referencing" } }],
      ["reply-node", { config: { reply_type: "custom" } }],
      ["template", { config: { template: "Hello {{start.question}}" }, nodes: [startNode] }],
      ["http", { config: { method: "POST", url: "https://example.com" } }],
      ["iteration", { config: { mode: "repeat", count: 3 } }],
      ["iteration", { config: { mode: "items" } }],
      ["iteration-end", { config: { value: "{{start.question}}" }, nodes: [startNode] }],
      ["variable", { config: { value: "abc" } }],
      [
        "tool",
        {
          tools: [makeTool({ id: "t-1", display_name: "Time Tool" })],
          config: { tool: { tool_id: "t-1", version_id: "ver-1" } },
        },
      ],
      ["tool", { config: { mcp_source_id: "src-mcp", tool: {} } }],
      ["tool", { config: { tool: { tool_id: "unknown-tool" } } }],
      ["agent", { config: { agent_version_id: "unknown-ver" } }],
      ["agent", { config: {} }],
      ["mcp", { config: { tool_name: "search_docs" } }],
      ["mcp", { config: {} }],
    ]

    for (const [type, overrides] of cases) {
      cleanup()
      renderNode(nodeData(type, overrides))
      fireEvent.click(screen.getByRole("button", { name: "收起节点" }))
      expect(screen.getByRole("button", { name: "展开节点" })).toBeTruthy()
    }
  })

  test("covers TextEditor source mode, cut clipboard, caret adjustment, and JsonEditor objectOnly error", async () => {
    const updates: WorkflowNodeData[] = []
    const startNode: WorkflowNode = {
      id: "start",
      type: "workflow",
      position: { x: 0, y: 0 },
      data: nodeData("start", { title: "开始" }),
    }
    const { unmount } = renderNode(
      nodeData("llm", {
        nodes: [startNode],
        edges: [{ id: "e1", source: "start", target: "node-1" }],
        config: { prompt: "Ask {{start.question}} now" },
        onUpdate: (next) => updates.push(next),
      })
    )

    const textarea = screen.getByLabelText("提示词") as HTMLTextAreaElement
    textarea.setSelectionRange(0, 4)
    const setDataCalls: string[] = []
    fireEvent.cut(textarea, {
      clipboardData: {
        setData: (_t: string, v: string) => setDataCalls.push(v),
      },
    })
    expect(setDataCalls.length).toBe(1)

    // Toggle source code mode if available, and insert variable
    const sourceToggle = screen.queryByRole("button", { name: /源码|编辑/ })
    if (sourceToggle) {
      fireEvent.click(sourceToggle)
    }
    const insertVarBtn = screen.getByRole("button", { name: /插入变量/ })
    fireEvent.pointerDown(insertVarBtn)
    fireEvent.click(insertVarBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: /用户问题/ }))
    expect(updates.length).toBeGreaterThan(0)

    // Trigger onChange with shifted caret (non-composing)
    fireEvent.change(textarea, {
      target: { value: "Updated text", selectionStart: 3 },
    })

    unmount()

    // HTTP params uses JsonEditor with objectOnly=true -> typing an array sets invalid
    renderNode(
      nodeData("http", {
        config: {
          method: "POST",
          url: "https://example.com",
          params: { q: "test" },
        },
        onUpdate: (next) => updates.push(next),
      })
    )
    const paramsEditor = screen.getByLabelText("查询参数（JSON）")
    fireEvent.change(paramsEditor, { target: { value: "[1, 2, 3]" } })
    expect(screen.getByText("JSON 格式无效")).toBeTruthy()

    // Switch HTTP method to GET -> resets body to null
    const methodBtn = screen.getByRole("button", { name: "请求方法" })
    fireEvent.pointerDown(methodBtn)
    fireEvent.click(methodBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: "GET" }))
    expect(updates.at(-1)?.config).toMatchObject({ method: "GET", body: null })
  })

  test("covers End node OutputValue custom JsonEditor, variable insert, duplicate key guard, and readOnly", async () => {
    const updates: WorkflowNodeData[] = []
    const startNode: WorkflowNode = {
      id: "start",
      type: "workflow",
      position: { x: 0, y: 0 },
      data: nodeData("start", { title: "开始" }),
    }
    const { unmount } = renderNode(
      nodeData("end", {
        nodes: [startNode],
        edges: [{ id: "e1", source: "start", target: "node-1" }],
        config: {
          outputs: {
            result: "{{start.question}}",
            meta: { nested: true },
          },
        },
        onUpdate: (next) => updates.push(next),
      })
    )

    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))

    // Duplicate key edit is ignored
    const keyInputs = screen.getAllByDisplayValue("meta")
    const countBeforeDup = updates.length
    fireEvent.change(keyInputs[0]!, { target: { value: "result" } })
    expect(updates.length).toBe(countBeforeDup)

    // Toggle custom editor on non-string `meta` -> renders JsonEditor
    const customBtns = screen.getAllByRole("button", { name: "自定义" })
    fireEvent.click(customBtns[1]!)
    const exprEditor = screen.getByLabelText("表达式")
    fireEvent.change(exprEditor, { target: { value: '{"nested": false}' } })
    expect(updates.at(-1)?.config.outputs).toMatchObject({
      meta: { nested: false },
    })

    // Insert variable via OutputValue VariablePicker
    const pickerBtns = screen.getAllByRole("button", { name: /选择引用变量|用户问题/ })
    fireEvent.pointerDown(pickerBtns.at(-1)!)
    fireEvent.click(pickerBtns.at(-1)!)
    fireEvent.click(await screen.findByRole("menuitem", { name: /用户问题/ }))
    expect(updates.length).toBeGreaterThan(countBeforeDup + 1)

    unmount()
    // Read-only end node hides custom/add/delete controls
    renderNode(
      nodeData("end", {
        readOnly: true,
        config: { outputs: { result: "x" } },
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.queryByRole("button", { name: "添加" })).toBeNull()
  })

  test("covers LLM reasoning outputs, skills, workflow dialogue type, MCP >20 partial group remove, and model checkmarks", async () => {
    const updates: WorkflowNodeData[] = []
    const groupAServer = {
      ...makeMcpServer("srv-a", "Group A MCP"),
      tools: Array.from({ length: 19 }, (_, i) => ({
        name: `ga_${i}`,
        description: "",
        input_schema: {},
        annotations: null,
        definition_hash: `ha-${i}`,
        policy_mode: "read_only" as const,
      })),
    } as unknown as McpServer
    const groupBServer = {
      ...makeMcpServer("srv-b", "Group B MCP"),
      tools: Array.from({ length: 3 }, (_, i) => ({
        name: `gb_${i}`,
        description: "",
        input_schema: {},
        annotations: null,
        definition_hash: `hb-${i}`,
        policy_mode: "read_only" as const,
      })),
    } as unknown as McpServer
    const selectedMcpRefs = [
      ...Array.from({ length: 19 }, (_, i) => ({
        server_id: "srv-a",
        tool_name: `ga_${i}`,
      })),
      { server_id: "srv-b", tool_name: "gb_0" },
    ]

    const { unmount } = renderNode(
      nodeData("llm", {
        mcpServers: [groupAServer, groupBServer],
        config: {
          model_id: "model-1",
          prompt: "Hi",
          model_setting: { reasoning_content_enable: true },
          dialogue_type: "WORKFLOW",
          skills: [{ skill_id: "sk-1", version_id: "sv-1" }],
          mcp_enable: true,
          mcp_servers: selectedMcpRefs,
          is_result: false,
        },
        onUpdate: (next) => updates.push(next),
      })
    )

    // Open model dropdown to hit selected model checkmark & visibility label
    const modelTrigger = screen.getByRole("button", { name: "节点模型" })
    fireEvent.pointerDown(modelTrigger)
    fireEvent.click(modelTrigger)
    expect(await screen.findByText("✓")).toBeTruthy()
    fireEvent.click(screen.getByRole("menuitem", { name: /使用工作流默认模型/ }))

    // Open advanced model settings dialog with reasoning enabled
    fireEvent.click(screen.getByRole("button", { name: "高级模型设置" }))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByRole("switch", { name: "思考过程" })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))

    // Open "更多设置" to hit reasoning output fields, WORKFLOW dialogue type, partial MCP group remove button
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.getByText("整条流程历史")).toBeTruthy()
    const removePartialBtn = screen.getByRole("button", {
      name: "移除工具 Group B MCP",
    })
    fireEvent.click(removePartialBtn)
    expect(updates.length).toBeGreaterThan(0)

    unmount()
    // Render with mcp_enable: false to hit unchecked branch
    renderNode(
      nodeData("llm", {
        mcpServers: [groupAServer],
        config: {
          prompt: "Hi",
          mcp_enable: false,
          mcp_servers: [],
        },
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.getByLabelText("启用 MCP")).toBeTruthy()
  })

  test("covers condition 3+ branches, not_eq, valueless compare, form field types, reply referencing paths, knowledge legacy id, reranker, tool/agent/mcp details", async () => {
    const updates: WorkflowNodeData[] = []
    const startNode: WorkflowNode = {
      id: "start",
      type: "workflow",
      position: { x: 0, y: 0 },
      data: nodeData("start", { title: "开始" }),
    }

    // 1. Condition with 4 branches (IF, ELSE IF, ELSE IF 2, ELSE), not_eq and is_null
    const c1 = renderNode(
      nodeData("condition", {
        nodes: [startNode],
        config: {
          branch: [
            {
              id: "if-1",
              type: "IF",
              condition: "and",
              conditions: [
                { field: ["start", "question"], compare: "not_eq", value: "x" },
              ],
            },
            {
              id: "elif-1",
              type: "ELSE IF",
              condition: "and",
              conditions: [
                { field: ["start", "question"], compare: "is_null", value: "" },
              ],
            },
            {
              id: "elif-2",
              type: "ELSE IF",
              condition: "and",
              conditions: [
                { field: ["start", "question"], compare: "eq", value: "y" },
              ],
            },
            { id: "else-1", type: "ELSE", condition: "and", conditions: [] },
          ],
        },
      })
    )
    expect(screen.getByText("ELSE IF 2")).toBeTruthy()
    expect(screen.getByText("不等于")).toBeTruthy()
    c1.unmount()

    // 2. Form node with date/number/textarea/select fields + readOnly
    const c2 = renderNode(
      nodeData("form-node", {
        readOnly: true,
        config: {
          form_field_list: [
            { variable: "d", name: "日期", type: "date", is_required: false, default_value: "", show_default_value: false, optionList: [] },
            { variable: "n", name: "数字", type: "number", is_required: false, default_value: "", show_default_value: false, optionList: [] },
            { variable: "t", name: "多行", type: "textarea", is_required: false, default_value: "", show_default_value: false, optionList: [] },
          ],
        },
      })
    )
    expect(screen.getByText("日期")).toBeTruthy()
    expect(screen.getByText("数字")).toBeTruthy()
    expect(screen.getByText("多行文本")).toBeTruthy()
    c2.unmount()

    // 3. Reply node referencing valid path, unknown path, and invalid global path
    for (const fields of [
      [["start", "question"], ""],
      [["missing", "field"], ""],
      [["global", "nonexistent_global"], ""],
    ]) {
      cleanup()
      renderNode(
        nodeData("reply-node", {
          nodes: [startNode],
          config: { reply_type: "referencing", fields },
        })
      )
      expect(screen.getByText("指定回复")).toBeTruthy()
    }
    cleanup()

    // 4. Knowledge legacy knowledge_base_id + custom search_mode + Reranker setting + readOnly
    const c4 = renderNode(
      nodeData("knowledge", {
        config: { knowledge_base_id: "kb-1", search_mode: "unknown_mode" },
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.getByText("向量检索")).toBeTruthy()
    c4.unmount()

    const c5 = renderNode(
      nodeData("reranker-node", {
        readOnly: true,
        config: { reranker_model_id: "rr-1", reranker_setting: { top_n: 3 } },
      })
    )
    expect(screen.getByText("多路召回")).toBeTruthy()
    c5.unmount()

    // 5. Tool node with MCP source, disabled sibling tool, non-object schema prop, output_schema, and More settings
    const mcpGood = makeTool({
      id: "mcp-1",
      kind: "mcp",
      display_name: "Fetch Ticket",
      input_schema: {
        type: "object",
        properties: {
          bad_prop: "not-an-object",
          id: { type: "string", title: "Ticket ID" },
        },
      } as unknown as ToolDetail["input_schema"],
      output_schema: {
        type: "object",
        properties: { ticket_status: { type: "string" } },
      } as unknown as ToolDetail["output_schema"],
      source: { id: "src-crm", name: "CRM", kind: "mcp", transport: "streamable_http" },
    })
    const mcpDisabled = makeTool({
      id: "mcp-2",
      kind: "mcp",
      display_name: "Delete Ticket",
      status: "disabled",
      availability: "unavailable",
      can_use: false,
      source: { id: "src-crm", name: "CRM", kind: "mcp", transport: "streamable_http" },
    })
    const c6 = renderNode(
      nodeData("tool", {
        tools: [mcpGood, mcpDisabled],
        config: {
          tool: { tool_id: "mcp-1", version_id: "ver-1" },
          arguments: {},
        },
        onUpdate: (next) => updates.push(next),
      })
    )
    const mcpSelectBtn = screen.getByRole("button", { name: "Fetch Ticket" })
    fireEvent.pointerDown(mcpSelectBtn)
    fireEvent.click(mcpSelectBtn)
    expect(await screen.findByText("Delete Ticket")).toBeTruthy()
    // Re-selecting already selected tool returns early (line 3005)
    fireEvent.click(screen.getByRole("menuitem", { name: "Fetch Ticket" }))
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.getByDisplayValue("ver-1")).toBeTruthy()
    expect(screen.getByText("ticket_status")).toBeTruthy()
    c6.unmount()

    // 6. Agent node More settings shows published version
    const c7 = renderNode(
      nodeData("agent", {
        config: { agent_id: "agent-1", agent_version_id: "av-1" },
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "更多设置" }))
    expect(screen.getByDisplayValue("av-1")).toBeTruthy()
    c7.unmount()

    // 7. MCP legacy node with selected server_id & tool_name
    const c8 = renderNode(
      nodeData("mcp", {
        config: { server_id: "srv-1", tool_name: "search_docs" },
      })
    )
    const legacyMcpBtn = screen.getByRole("button", { name: /Docs MCP/ })
    fireEvent.pointerDown(legacyMcpBtn)
    fireEvent.click(legacyMcpBtn)
    expect(await screen.findByRole("menuitem", { name: /Docs MCP/ })).toBeTruthy()
    c8.unmount()

    // 8. Classifier readOnly + model dropdown with visibility
    const c9 = renderNode(
      nodeData("classifier", {
        readOnly: true,
        config: {
          model_id: "model-1",
          classes: [{ label: "A", handle: "a" }, { label: "B", handle: "b" }],
        },
      })
    )
    expect(screen.queryByRole("button", { name: "添加分类" })).toBeNull()
    c9.unmount()
  })

  test("covers focusTarget for form-node, knowledge, classifier, and inline rename Escape & Enter", async () => {
    const origRaf = window.requestAnimationFrame
    window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(0), 0)) as typeof window.requestAnimationFrame

    try {
      const startNode: WorkflowNode = {
        id: "start",
        type: "workflow",
        position: { x: 0, y: 0 },
        data: nodeData("start", { title: "开始" }),
      }

      for (const [type, config] of [
        ["form-node", { form_content_format: "{{gone.x}}", form_field_list: [] }],
        ["knowledge", { query: "{{gone.x}}" }],
        ["classifier", { input: "{{gone.x}}", classes: [{ label: "A", handle: "a" }] }],
        ["start", {}],
      ] as Array<[WorkflowNodeType, Record<string, unknown>]>) {
        cleanup()
        renderNode(
          nodeData(type, {
            nodes: [startNode],
            edges: [],
            config,
            focusRequest: { id: "node-1" },
          })
        )
        await new Promise((r) => setTimeout(r, 15))
        expect(screen.getByText(`Node ${type}`)).toBeTruthy()
      }

      // Inline rename: Escape cancels, Enter commits
      cleanup()
      const renamed: string[] = []
      renderNode(
        nodeData("llm", {
          title: "旧标题",
          onRename: (_id, nextTitle) => renamed.push(nextTitle),
        })
      )
      const openRename = async () => {
        const more = screen.getByTitle("更多")
        fireEvent.pointerDown(more)
        fireEvent.click(more)
        const item = await screen.findByRole("menuitem", { name: /重命名/ })
        fireEvent.click(item)
        return screen.queryByLabelText("节点名称")
      }
      const input1 = (await openRename()) as HTMLInputElement | null
      if (input1) {
        fireEvent.change(input1, { target: { value: "临时取消" } })
        fireEvent.keyDown(input1, { key: "Escape" })
        expect(renamed).toEqual([])
      }

      const input2 = (await openRename()) as HTMLInputElement | null
      if (input2) {
        fireEvent.change(input2, { target: { value: "新标题" } })
        fireEvent.keyDown(input2, { key: "Enter" })
        fireEvent.blur(input2)
        await waitFor(() => expect(renamed).toEqual(["新标题"]))
      }
    } finally {
      window.requestAnimationFrame = origRaf
    }
  })
})
