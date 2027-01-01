/* @jsxImportSource react */
import { beforeEach, describe, expect, test } from "bun:test"
import { useState } from "react"

import { ToolPicker } from "@/components/tools/tool-picker"
import type { ToolRef, ToolSummary } from "@/lib/api/tools"
import {
  fireEvent,
  jsonResponse,
  renderPage,
  screen,
  waitFor,
  within,
} from "./helpers/dom"

const tools: ToolSummary[] = [
  {
    id: "tool-use",
    workspace_id: "ws-1",
    kind: "mcp",
    function_name: "lookup",
    display_name: "Lookup account",
    description: "Find an account by email",
    current_version_id: "version-2",
    status: "active",
    availability: "available",
    source: {
      id: "source-1",
      name: "Finance",
      kind: "mcp",
      transport: null,
    },
    created_by_user_id: "u-1",
    permission: "use",
    can_view: true,
    can_use: true,
    can_manage: false,
  },
  {
    id: "tool-view",
    workspace_id: "ws-1",
    kind: "mcp",
    function_name: "private_report",
    display_name: "Private report",
    description: "View only",
    current_version_id: "version-1",
    status: "active",
    availability: "available",
    source: { id: "source-2", name: "Reports", kind: "mcp", transport: "sse" },
    created_by_user_id: "u-2",
    permission: "view",
    can_view: true,
    can_use: false,
    can_manage: false,
  },
  {
    id: "internal-artifact",
    workspace_id: "ws-1",
    kind: "builtin",
    function_name: "create_artifact",
    display_name: "Create downloadable file",
    description: "Legacy internal artifact runtime",
    current_version_id: "artifact-version-1",
    status: "active",
    availability: "available",
    source: {
      id: "source-builtin",
      name: "Built-in",
      kind: "builtin",
      transport: null,
    },
    created_by_user_id: null,
    permission: "use",
    can_view: true,
    can_use: true,
    can_manage: false,
  },
]

let response: () => Promise<Response>

beforeEach(() => {
  response = async () => jsonResponse(tools)
  globalThis.fetch = (() => response()) as unknown as typeof fetch
})

function picker(
  value: ToolRef[] = [],
  onChange: (value: ToolRef[]) => void = () => undefined
) {
  return (
    <ToolPicker
      open
      onOpenChange={() => undefined}
      token="token"
      workspaceId="ws-1"
      value={value}
      onChange={onChange}
    />
  )
}

describe("ToolPicker", () => {
  test("loads searchable usable tools and excludes view-only tools", async () => {
    renderPage(picker())
    expect(screen.getByText("正在加载工具")).toBeTruthy()
    await screen.findByText("Finance")
    expect(screen.queryByText("Private report")).toBeNull()
    expect(screen.queryByText("Create downloadable file")).toBeNull()

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "finance" },
    })
    expect(screen.getByText("Finance")).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "missing" },
    })
    expect(screen.getByText("没有匹配的工具")).toBeTruthy()
  })

  test("shows and selects built-in Skill tools", async () => {
    response = async () =>
      jsonResponse([
        {
          id: "skill-pdf",
          workspace_id: "ws-1",
          kind: "builtin",
          function_name: "pdf_skill",
          display_name: "PDF Skill",
          description: "Create PDF files",
          current_version_id: "skill-pdf-v1",
          status: "active",
          availability: "available",
          source: {
            id: "source-builtin",
            name: "Built-in",
            kind: "builtin",
            transport: null,
          },
          created_by_user_id: null,
          permission: "use",
          can_view: true,
          can_use: true,
          can_manage: false,
        } satisfies ToolSummary,
      ])
    const changes: ToolRef[][] = []
    renderPage(picker([], (value) => changes.push(value)))
    await screen.findByText("生成 PDF")
    fireEvent.click(screen.getByRole("checkbox", { name: "生成 PDF" }))
    expect(changes.at(-1)).toEqual([
      { tool_id: "skill-pdf", version_id: "skill-pdf-v1" },
    ])
  })

  test.each([
    ["skill_creator", "active", "技能创建"],
    ["skill_creator", "disabled", "技能创建"],
    ["web_search", "active", "联网搜索"],
    ["web_search", "disabled", "联网搜索"],
  ])(
    "hides implicit %s (%s) and its old binding, preserving same-name MCP tools",
    async (functionName, status, label) => {
      const implicit = {
        ...tools[2]!,
        id: "implicit",
        function_name: functionName,
        status,
      }
      response = async () =>
        jsonResponse([implicit, { ...tools[0]!, function_name: functionName }])
      renderPage(picker([{ tool_id: implicit.id, version_id: "old" }]))
      await screen.findByRole("checkbox", { name: "Finance" })
      expect(screen.queryByText(label)).toBeNull()
      expect(screen.queryByText("已选但不可用")).toBeNull()
      expect(screen.getByText("已选择 0 个工具")).toBeTruthy()
      expect(
        screen.getByRole("button", { name: "内置工具" }).textContent
      ).toContain("0")
      expect(
        screen.getByRole("button", { name: "全部工具" }).textContent
      ).toContain("1")
    }
  )

  test("groups regular tools and excludes image generation, bash and the implicit installer", async () => {
    const imageTool: ToolSummary = {
      ...tools[2]!,
      id: "image-tool",
      function_name: "generate_image",
      display_name: "Image generation",
      description: "Generate images",
    }
    const pdfTool: ToolSummary = {
      ...imageTool,
      id: "skill-pdf",
      function_name: "pdf_skill",
      display_name: "PDF",
    }
    response = async () =>
      jsonResponse([
        tools[0],
        {
          ...tools[1]!,
          can_use: true,
          permission: "use",
        },
        pdfTool,
        imageTool,
        {
          ...imageTool,
          id: "skill-installer",
          function_name: "install_skill_dependencies",
          display_name: "Install Skill dependencies",
        },
        {
          ...imageTool,
          id: "builtin-bash",
          function_name: "bash",
          display_name: "Command line",
        },
      ])

    function Harness() {
      const [value, setValue] = useState<ToolRef[]>([])
      return picker(value, setValue)
    }

    renderPage(<Harness />)
    await screen.findByText("生成 PDF")
    const categories = within(screen.getByRole("group", { name: "工具分类" }))
    expect(screen.getByRole("region", { name: "内置工具" })).toBeTruthy()
    expect(screen.getByRole("region", { name: "MCP 工具" })).toBeTruthy()
    expect(screen.queryByRole("region", { name: "Python" })).toBeNull()
    expect(screen.queryByText("Install Skill dependencies")).toBeNull()
    expect(screen.queryByText("命令行") === null).toBe(true)
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(
      categories.getByRole("button", { name: "全部工具" }).textContent
    ).toContain("3")

    fireEvent.click(categories.getByRole("button", { name: "MCP 工具" }))
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(screen.getByText("Finance")).toBeTruthy()
    fireEvent.click(screen.getByRole("checkbox", { name: "Reports" }))
    expect(screen.getByText("已选择 1 个工具")).toBeTruthy()

    fireEvent.click(categories.getByRole("button", { name: "内置工具" }))
    expect(screen.getByText("生成 PDF")).toBeTruthy()
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(screen.queryByText("Private report")).toBeNull()
    expect(screen.getByText("已选择 1 个工具")).toBeTruthy()

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "finance" },
    })
    expect(screen.getByText("没有匹配的工具")).toBeTruthy()
    fireEvent.click(categories.getByRole("button", { name: "全部工具" }))
    expect(screen.getByText("Finance")).toBeTruthy()
    expect(screen.queryByText("Install Skill dependencies")).toBeNull()
  })

  test("keeps a separately configured image binding when regular tools change", async () => {
    const imageTool: ToolSummary = {
      ...tools[2]!,
      id: "image-tool",
      function_name: "generate_image",
      current_version_id: "image-version",
    }
    response = async () => jsonResponse([tools[0], imageTool])
    const changes: ToolRef[][] = []
    renderPage(
      picker(
        [{ tool_id: imageTool.id, version_id: "image-version" }],
        (value) => changes.push(value)
      )
    )
    await screen.findByText("Finance")
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(screen.getByText("已选择 0 个工具")).toBeTruthy()
    fireEvent.click(screen.getByRole("checkbox", { name: "Finance" }))
    expect(changes.at(-1)).toEqual([
      { tool_id: "image-tool", version_id: "image-version" },
      { tool_id: "tool-use", version_id: "version-2" },
    ])
  })

  test("retains unavailable bindings, allows removal, and never upgrades implicitly", async () => {
    const changes: ToolRef[][] = []
    renderPage(
      picker(
        [
          { tool_id: "tool-use", version_id: "version-1" },
          { tool_id: "removed", version_id: "old-version" },
        ],
        (value) => changes.push(value)
      )
    )
    await screen.findByText("Finance")
    expect(screen.getByText("已固定旧版本")).toBeTruthy()
    expect(screen.getByText("工具已不可用或授权已撤销")).toBeTruthy()
    expect(changes).toEqual([])

    fireEvent.click(screen.getByRole("button", { name: "移除工具 removed" }))
    expect(changes.at(-1)).toEqual([
      { tool_id: "tool-use", version_id: "version-1" },
    ])
  })

  test("shows retry after an error and restores focusable content", async () => {
    response = async () => jsonResponse({ detail: "offline" }, 503)
    renderPage(picker())
    await screen.findByText("工具加载失败")
    response = async () => jsonResponse(tools)
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await screen.findByText("Finance")
    expect((screen.getByRole("searchbox") as HTMLInputElement).disabled).toBe(
      false
    )
  })

  test("supports keyboard selection and a mobile-safe dialog width", async () => {
    const changes: ToolRef[][] = []
    renderPage(picker([], (value) => changes.push(value)))
    await screen.findByText("Finance")
    const dialog = screen.getByRole("dialog", { name: "选择工具" })
    expect(dialog.className).toContain("w-[calc(100%-2rem)]")
    const option = within(dialog).getByRole("checkbox", {
      name: "Finance",
    })
    const search = within(dialog).getByRole("searchbox")
    search.focus()
    fireEvent.keyDown(search, { key: "ArrowDown" })
    expect(document.activeElement).toBe(option)
    fireEvent.keyDown(option, { key: "Enter" })
    expect(changes.at(-1)).toEqual([
      { tool_id: "tool-use", version_id: "version-2" },
    ])
  })

  test("closes with Escape and restores focus to the trigger", async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open tools
          </button>
          <ToolPicker
            open={open}
            onOpenChange={setOpen}
            token="token"
            workspaceId="ws-1"
            value={[]}
            onChange={() => undefined}
          />
        </>
      )
    }

    renderPage(<Harness />)
    const trigger = screen.getByRole("button", { name: "Open tools" })
    trigger.focus()
    fireEvent.click(trigger)
    await screen.findByText("Finance")
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("searchbox"))
    )
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement === trigger).toBe(true))
  })
})
