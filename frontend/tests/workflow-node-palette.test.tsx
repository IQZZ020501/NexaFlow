/* @jsxImportSource react */
import { describe, expect, test } from "bun:test"

import { WorkflowNodePalette } from "@/components/workflows/workflow-node-palette"
import type { Agent } from "@/lib/api/agents"
import type { ToolDetail } from "@/lib/api/tools"
import type { WorkflowNodeType } from "@/lib/api/workflows"
import { createWorkflowNode } from "@/lib/workflows/graph"
import { translate } from "./helpers/translations"
import { fireEvent, renderPage, screen, within } from "./helpers/dom"

const tool: ToolDetail = {
  id: "tool-1",
  workspace_id: "ws-1",
  kind: "mcp",
  function_name: "lookup",
  display_name: "Mine",
  description: "Lookup data",
  current_version_id: "version-1",
  status: "active",
  availability: "available",
  source: { id: "source-1", name: "Mine", kind: "mcp", transport: null },
  created_by_user_id: "u-1",
  permission: "owner",
  can_view: true,
  can_use: true,
  can_manage: true,
  version_id: "version-1",
  revision: 1,
  input_schema: { type: "object", properties: { query: { type: "string" } } },
  output_schema: { type: "object" },
  approval: "auto",
  effect: "pure",
  workflow_callable: true,
  parallel_safe: false,
}

const agent: Agent & { current_published_version_id: string | null } = {
  id: "agent-1",
  workspace_id: "ws-1",
  name: "Research agent",
  app_type: "agent",
  description: "Research topics",
  interaction_config: {
    prologue: "",
    tts_type: "NONE",
    file_upload: false,
    file_upload_setting: { file_upload_type: [] },
    user_input_title: "",
  },
  instructions: "Research",
  model_id: "model-1",
  knowledge_base_ids: [],
  mcp_tools: [],
  status: "active",
  published: true,
  current_published_version_id: "agent-version-1",
  has_unpublished_changes: false,
  published_by_user_id: "u-1",
  published_at: "2026-08-17T00:00:00Z",
  created_by_user_id: "u-1",
  can_edit: false,
  created_at: "2026-08-17T00:00:00Z",
  updated_at: "2026-08-17T00:00:00Z",
}

describe("WorkflowNodePalette", () => {
  function openNext(source: WorkflowNodeType, target?: WorkflowNodeType) {
    const before = createWorkflowNode(source, "A", 0)
    const after = target ? createWorkflowNode(target, "B", 1) : undefined
    const nodes = after ? [before, after] : [before]
    const added: string[] = []
    renderPage(
      <WorkflowNodePalette
        tools={[]}
        agents={[]}
        graph={{ nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        anchor={document.body}
        sourceId={before.id}
        targetId={after?.id}
        inserting={Boolean(after)}
        onAdd={(type) => added.push(type)}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    return added
  }

  function suggestions() {
    return within(screen.getByRole("group", { name: "推荐节点" }))
      .getAllByRole("button")
      .map((button) => button.textContent)
  }

  test("suggests the first step once and keeps the rest of the node list available", () => {
    const added = openNext("start")
    expect(suggestions()).toEqual(["大语言模型", "知识检索节点"])
    expect(screen.queryByRole("button", { name: "开始节点" })).toBeNull()
    expect(screen.getByRole("button", { name: "问题优化" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "问题分类器" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "知识检索节点" }))
    expect(added).toEqual(["knowledge"])
  })

  test("uses both ends of a wire and never inserts another start or end", () => {
    openNext("start", "llm")
    expect(suggestions()[0]).toBe("知识检索节点")
    expect(
      screen.queryByRole("button", { name: /开始节点|结束节点/ })
    ).toBeNull()
    expect(screen.getByRole("button", { name: "大语言模型" })).toBeTruthy()
  })

  test("keeps the end out of insertions after generation", () => {
    openNext("llm", "end")
    expect(suggestions()).toContain("指定回复")
    expect(screen.queryByRole("button", { name: /结束节点/ })).toBeNull()
  })

  test("suggests an end after an answer", () => {
    const added = openNext("llm")
    expect(suggestions()[0]).toBe("结束节点")
    fireEvent.click(screen.getByRole("button", { name: "结束节点" }))
    expect(added).toEqual(["end"])
  })

  test.each([
    ["start", "knowledge", "大语言模型"],
    ["knowledge", "llm", "多路召回"],
    ["classifier", "end", "指定回复"],
    ["condition", "end", "指定回复"],
    ["document-extract-node", "end", "大语言模型"],
    ["reply-node", "end", "大语言模型"],
  ] as const)("ranks nodes between %s and %s", (source, target, first) => {
    openNext(source, target)
    expect(suggestions()).toHaveLength(2)
    expect(suggestions()[0]).toBe(first)
  })

  test("offers the existing end for another branch, never for a duplicate connection", () => {
    const step = createWorkflowNode("classifier", "A", 0)
    const end = createWorkflowNode("end", "B", 1)
    const edge = { id: "edge", source: step.id, target: end.id }
    const palette = (sourceHandle?: string) => (
      <WorkflowNodePalette
        tools={[]}
        agents={[]}
        graph={{
          nodes: [step, end],
          edges: [{ ...edge, sourceHandle }],
          viewport: { x: 0, y: 0, zoom: 1 },
        }}
        anchor={document.body}
        sourceId={step.id}
        onAdd={() => {}}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    const { unmount } = renderPage(palette("match"))
    expect(screen.getByRole("button", { name: "连接到结束节点" })).toBeTruthy()
    unmount()
    step.data.type = "llm"
    renderPage(palette())
    expect(screen.queryByRole("button", { name: /结束节点/ })).toBeNull()
  })

  test("filters all basic nodes and presets by name and restores suggestions on clear", () => {
    openNext("knowledge")
    expect(suggestions()[0]).toBe("大语言模型")
    const search = screen.getByRole("searchbox", { name: "按名称搜索" })
    fireEvent.change(search, { target: { value: " ai回答 " } })
    expect(screen.queryByRole("group", { name: "推荐节点" })).toBeNull()
    expect(screen.getByRole("button", { name: "大语言模型" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "指定回复" })).toBeNull()
    fireEvent.change(search, { target: { value: "知识库" } })
    expect(screen.getByRole("button", { name: "知识检索节点" })).toBeTruthy()
    fireEvent.change(search, { target: { value: "优化" } })
    expect(screen.getByRole("button", { name: "问题优化" })).toBeTruthy()
    fireEvent.change(search, { target: { value: "unmatched" } })
    expect(screen.getByText("没有匹配的节点")).toBeTruthy()
    fireEvent.change(search, { target: { value: "" } })
    expect(suggestions()[0]).toBe("大语言模型")
  })

  test("does not expose an add entry for read-only Workflows", () => {
    renderPage(
      <WorkflowNodePalette
        tools={[tool]}
        agents={[agent]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={() => undefined}
        t={(key, values) => translate("zh-Hans", key, values)}
        readOnly
      />
    )

    expect(screen.queryByRole("button", { name: "添加节点" })).toBeNull()
  })

  test("uses the exact three tabs and creates pinned tool and Agent nodes", () => {
    const added: Array<{ type: string; config?: Record<string, unknown> }> = []
    renderPage(
      <WorkflowNodePalette
        tools={[
          tool,
          {
            ...tool,
            id: "retired-python",
            kind: "python" as ToolDetail["kind"],
            display_name: "Retired Python",
          },
          {
            ...tool,
            id: "retired-inline",
            kind: "builtin",
            function_name: "inline_python",
            display_name: "Retired inline Python",
          },
        ]}
        agents={[agent]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={(type, _title, config) => added.push({ type, config })}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    expect(screen.queryByRole("group", { name: "推荐节点" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Python 代码" })).toBeNull()
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "基础节点",
      "工具",
      "Agent",
    ])
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    expect(screen.queryByRole("button", { name: /Retired/ })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Mine" }))
    expect(added.at(-1)).toEqual({
      type: "tool",
      config: {
        mcp_source_id: "source-1",
        tool: { tool_id: "", version_id: "" },
        arguments: {},
      },
    })

    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Agent" }), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(screen.getByRole("button", { name: "Research agent" }))
    expect(added.at(-1)).toEqual({
      type: "agent",
      config: {
        agent_id: "agent-1",
        agent_version_id: "agent-version-1",
        input: "{{start.question}}",
      },
    })
  })

  test("offers a built-in Skill as a selectable Workflow tool", () => {
    const added: Array<{ type: string; config?: Record<string, unknown> }> = []
    const skillTool: ToolDetail = {
      ...tool,
      kind: "builtin",
      id: "skill-documents",
      function_name: "documents_skill",
      display_name: "Documents Skill",
      input_schema: {
        type: "object",
        properties: {
          content: { type: "string" },
          filename: { type: "string" },
        },
      },
    }
    renderPage(
      <WorkflowNodePalette
        tools={[skillTool]}
        agents={[]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={(type, _title, config) => added.push({ type, config })}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(screen.getByRole("button", { name: "生成 Word" }))
    expect(added.at(-1)).toEqual({
      type: "tool",
      config: {
        tool: { tool_id: "skill-documents", version_id: "version-1" },
        arguments: {},
      },
    })
  })

  test("does not offer the legacy artifact runtime as a Workflow tool", () => {
    renderPage(
      <WorkflowNodePalette
        tools={[
          {
            ...tool,
            function_name: "create_artifact",
            display_name: "Create downloadable file",
          },
        ]}
        agents={[]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={() => undefined}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    expect(screen.queryByRole("button", { name: "创建文件" })).toBeNull()
  })

  test("keeps visible tools disabled with localized reasons and filters Agents", () => {
    const added: string[] = []
    renderPage(
      <WorkflowNodePalette
        tools={[
          {
            ...tool,
            id: "approval-tool",
            display_name: "Approval tool",
            source: {
              ...tool.source,
              id: "Approval tool",
              name: "Approval tool",
            },
            approval: "each_call",
          },
          {
            ...tool,
            id: "disabled-tool",
            display_name: "Disabled tool",
            source: {
              ...tool.source,
              id: "Disabled tool",
              name: "Disabled tool",
            },
            approval: "disabled",
          },
          {
            ...tool,
            id: "unavailable-tool",
            display_name: "Unavailable tool",
            source: {
              ...tool.source,
              id: "Unavailable tool",
              name: "Unavailable tool",
            },
            availability: "unavailable",
          },
          {
            ...tool,
            id: "forbidden-tool",
            display_name: "Forbidden tool",
            source: {
              ...tool.source,
              id: "Forbidden tool",
              name: "Forbidden tool",
            },
            can_use: false,
          },
          {
            ...tool,
            id: "direct-only-tool",
            display_name: "Direct only tool",
            source: {
              ...tool.source,
              id: "Direct only tool",
              name: "Direct only tool",
            },
            workflow_callable: false,
          },
        ]}
        agents={[
          {
            ...agent,
            id: "draft",
            published: false,
            current_published_version_id: null,
          },
          { ...agent, id: "private", publication_scope: "private" },
          { ...agent, id: "workflow", app_type: "workflow" },
        ]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={(type) => added.push(type)}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    for (const name of [
      "Disabled tool",
      "Unavailable tool",
      "Forbidden tool",
      "Direct only tool",
    ]) {
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled
      ).toBe(true)
    }
    expect(
      (
        screen.getByRole("button", {
          name: "Approval tool",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false)
    expect(screen.getByText("需要逐次审批")).toBeTruthy()
    expect(screen.getByText("工具调用已禁用")).toBeTruthy()
    expect(screen.getByText("工具当前不可用")).toBeTruthy()
    expect(screen.getByText("没有使用权限")).toBeTruthy()
    expect(screen.getByText("不支持工作流调用")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Approval tool" }))
    expect(added).toEqual(["tool"])
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Agent" }), {
      button: 0,
      ctrlKey: false,
    })
    expect(screen.getByText("暂无可用 Agent")).toBeTruthy()
  })

  test("shows a retryable error when any Tool detail could not load", () => {
    let retries = 0
    renderPage(
      <WorkflowNodePalette
        tools={[tool]}
        agents={[]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        toolsError="detail unavailable"
        onRetryTools={() => {
          retries += 1
        }}
        onAdd={() => undefined}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    expect(screen.getByText("工具加载失败")).toBeTruthy()
    expect(screen.getByText("detail unavailable")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Mine" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(retries).toBe(1)
  })
  test("adds one MCP service entry when only a later operation is callable", () => {
    const added: Array<{
      type: string
      title?: string
      config?: Record<string, unknown>
    }> = []
    renderPage(
      <WorkflowNodePalette
        tools={[
          { ...tool, can_use: false, current_version_id: null },
          { ...tool, id: "allowed", display_name: "Allowed operation" },
        ]}
        agents={[]}
        graph={{ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }}
        onAdd={(type, title, config) => added.push({ type, title, config })}
        t={(key, values) => translate("zh-Hans", key, values)}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "添加节点" }))
    fireEvent.mouseDown(screen.getByRole("tab", { name: "工具" }), {
      button: 0,
      ctrlKey: false,
    })
    expect(screen.queryByText("Allowed operation")).toBeNull()
    expect(screen.queryByText("Lookup data")).toBeNull()
    const service = screen.getByRole("button", {
      name: "Mine",
    }) as HTMLButtonElement
    expect(service.disabled).toBe(false)
    fireEvent.click(service)
    expect(added).toEqual([
      {
        type: "tool",
        title: "Mine",
        config: {
          mcp_source_id: "source-1",
          tool: { tool_id: "", version_id: "" },
          arguments: {},
        },
      },
    ])
  })
})
