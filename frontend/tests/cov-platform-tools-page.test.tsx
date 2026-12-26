/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { isPrivateMcpUrl } from "@/components/tools/mcp-form"
import { ToolsPage } from "@/components/tools/tools-page"
import type { ToolDetail, ToolSourceDetail, ToolSummary } from "@/lib/api/tools"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
  within,
} from "./helpers/dom"

const session = makeSession()
mockUseSession(session)

function makeTool(overrides: Partial<ToolSummary> = {}): ToolSummary {
  return {
    id: "t-1",
    workspace_id: "ws-1",
    kind: "builtin",
    function_name: "custom_builtin",
    display_name: "Custom Builtin",
    description: "Builtin desc",
    current_version_id: "v-1",
    status: "active",
    availability: "available",
    source: {
      id: "src-builtin",
      name: "Builtin",
      kind: "builtin",
      transport: null,
    },
    created_by_user_id: "u-1",
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-02T00:00:00Z",
    permission: "owner",
    can_view: true,
    can_use: true,
    can_manage: true,
    ...overrides,
  }
}

function makeDetail(summary: ToolSummary): ToolDetail {
  return {
    ...summary,
    version_id: summary.current_version_id,
    revision: 1,
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    approval: "auto",
    effect: "pure",
    workflow_callable: true,
    parallel_safe: false,
  }
}

function makeSource(overrides: Partial<ToolSourceDetail> = {}): ToolSourceDetail {
  return {
    id: "src-mcp-1",
    mcp_server_id: "srv-1",
    workspace_id: "ws-1",
    name: "Remote MCP",
    kind: "mcp",
    transport: "streamable_http",
    status: "active",
    url: "https://mcp.example.com/mcp",
    has_bearer_token: false,
    bearer_token_hint: null,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-02T00:00:00Z",
    tool_count: 1,
    ...overrides,
  }
}

beforeEach(() => {
  Object.assign(session, makeSession())
  session.notify = mock(() => undefined)
})

afterEach(() => {
  cleanup()
})

describe("mcp-form & BuiltinToolIcon edge coverage", () => {
  test("isPrivateMcpUrl handles IPv4-mapped IPv6 addresses", () => {
    expect(isPrivateMcpUrl("http://[::ffff:7f00:1]/mcp")).toBe(true)
    expect(isPrivateMcpUrl("http://[::ffff:0a00:1]/mcp")).toBe(true)
    expect(isPrivateMcpUrl("http://[::ffff:0808:0808]/mcp")).toBe(false)
  })

  test("BuiltinToolIcon matches skill keyword fallback", () => {
    const { container } = renderPage(
      <BuiltinToolIcon functionName="custom_skill_runner" />
    )
    expect(container.querySelector("svg")).toBeTruthy()
  })
})

describe("ToolsPage coverage", () => {
  test("renders flat builtin tool cards, management menu, move/permissions dialogs, detail error+retry, and builtinTools section on skills tab", async () => {
    const builtin = makeTool({
      id: "t-b1",
      kind: "builtin",
      function_name: "custom_builtin",
      display_name: "Custom Builtin",
      can_manage: true,
    })
    const unavailable = makeTool({
      id: "t-b2",
      kind: "builtin",
      function_name: "other_builtin",
      display_name: "Other Builtin",
      availability: "unavailable",
      can_manage: false,
      description: "",
    })
    let detailCalls = 0

    globalThis.fetch = (async (input, _init) => {
      const url = String(input)
      if (url.includes("/resource-folders/resources/move")) {
        return new Response(null, { status: 204 })
      }
      if (url.includes("/resource-folders")) {
        return jsonResponse([
          {
            id: "f-1",
            workspace_id: "ws-1",
            resource_type: "tool",
            parent_id: null,
            name: "Tools Folder",
            created_by_user_id: "u-1",
            created_at: "2026-09-01T00:00:00Z",
            updated_at: "2026-09-01T00:00:00Z",
          },
        ])
      }
      if (url.includes("/tools/t-b1/permissions")) return jsonResponse([])
      if (url.includes("/tools/t-b1")) {
        detailCalls += 1
        if (detailCalls === 1) return jsonResponse({ detail: "Boom" }, 500)
        return jsonResponse(makeDetail({ ...builtin, can_manage: false }))
      }
      if (url.includes("/tools?")) return jsonResponse([builtin, unavailable])
      if (url.includes("/members")) return jsonResponse([])
      return jsonResponse([])
    }) as typeof fetch

    const view = renderPage(<ToolsPage />)
    await screen.findByText("Custom Builtin")
    expect(screen.getByText("Other Builtin")).toBeTruthy()
    expect(screen.getByText("不可用")).toBeTruthy()

    // Open tool management menu -> 授权 -> open & close ToolPermissionsDialog
    const menuTrigger = screen.getByRole("button", {
      name: "管理工具 Custom Builtin",
    })
    fireEvent.pointerDown(menuTrigger, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "授权" }))
    const permDlg = await screen.findByRole("dialog")
    fireEvent.keyDown(permDlg, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Open tool management menu -> 查看详情 -> fails first -> retry succeeds -> close
    fireEvent.pointerDown(menuTrigger, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "查看详情" }))
    const alert = await screen.findByRole("alert")
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }))
    await screen.findByText("输入 Schema")
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Open tool management menu -> 移动到文件夹 -> move
    fireEvent.pointerDown(menuTrigger, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到文件夹" }))
    const moveDlg = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(moveDlg).getByRole("button", { name: "Tools Folder" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Also render with initialKind="builtin" so builtinTools section (lines 923-965) renders
    view.unmount()
    renderPage(<ToolsPage initialKind="builtin" />)
    await screen.findByRole("heading", { name: "内置工具" })
    fireEvent.click(screen.getByText("Custom Builtin").closest("article")!)
    await screen.findByText("输入 Schema")
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  })

  test("covers MCP source management: refresh, toggle disable/enable, OAuth/AgentCalls/LongTasks dialogs, delete, empty & no-match states, and skill error", async () => {
    const notify = mock(() => undefined)
    session.notify = notify
    let currentSource = makeSource({ status: "active" })
    let failRefresh = false
    let failToggle = false
    let failDelete = false
    let deleteSkillFail = true

    globalThis.fetch = (async (input, _init) => {
      const url = String(input)
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/oauth")) {
        return jsonResponse({
          status: "disconnected",
          expires_at: null,
          configuration: {
            authorization_endpoint: "https://auth.example/a",
            token_endpoint: "https://auth.example/t",
            revocation_endpoint: "https://auth.example/r",
            client_id: "cid",
            client_auth_method: "none",
            scopes: [],
          },
        })
      }
      if (url.includes("/agent-calls")) return jsonResponse([])
      if (url.includes("/long-tasks")) {
        return jsonResponse({ tools: ["submit"], contracts: {} })
      }
      if (url.includes("/tool-sources/src-mcp-1/refresh")) {
        if (failRefresh) return jsonResponse({ detail: "Refresh failed" }, 500)
        return jsonResponse({ ...currentSource, tool_count: 2 })
      }
      if (url.includes("/tool-sources/src-mcp-1/disable")) {
        if (failToggle) return jsonResponse({ detail: "Disable failed" }, 500)
        currentSource = { ...currentSource, status: "disabled" }
        return jsonResponse(currentSource)
      }
      if (url.includes("/tool-sources/src-mcp-1/enable")) {
        currentSource = { ...currentSource, status: "active" }
        return jsonResponse(currentSource)
      }
      if (_init?.method === "DELETE" && url.includes("/tool-sources/src-mcp-1")) {
        if (failDelete) return jsonResponse({ detail: "Delete failed" }, 500)
        currentSource = undefined as unknown as ToolSourceDetail
        return new Response(null, { status: 204 })
      }
      if (url.includes("/tool-sources?")) {
        return jsonResponse(currentSource ? [currentSource] : [])
      }
      if (_init?.method === "DELETE" && url.includes("/agent-skills/")) {
        if (deleteSkillFail) return jsonResponse({ detail: "Skill err" }, 500)
        return new Response(null, { status: 204 })
      }
      if (url.includes("/agent-skills?")) {
        return jsonResponse([
          {
            id: "sk-1",
            workspace_id: "ws-1",
            name: "ErrSkill",
            description: "Desc",
            status: "active",
            can_manage: true,
            can_use: true,
            definition: { instructions: "Do", files: {} },
          },
        ])
      }
      if (url.includes("/tools?")) return jsonResponse([])
      return jsonResponse([])
    }) as typeof fetch

    renderPage(<ToolsPage initialKind="mcp" />)
    await screen.findByText("Remote MCP")

    // Search no match -> 没有匹配的工具
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "does-not-exist" },
    })
    expect(screen.getByText("没有匹配的工具")).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } })

    const openSourceMenu = () => {
      const btn = screen.getByRole("button", { name: "管理来源 Remote MCP" })
      fireEvent.pointerDown(btn, { button: 0 })
    }

    // Open OAuth dialog and close
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "OAuth 连接" }))
    const oauthDlg = await screen.findByRole("dialog", { name: "OAuth 连接" })
    await within(oauthDlg).findByRole("button", { name: "保存配置" })
    fireEvent.keyDown(oauthDlg, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Open Agent Calls dialog and close
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "Agent 调用设置" }))
    const callsDlg = await screen.findByRole("dialog", { name: "Agent 调用设置" })
    await within(callsDlg).findByText("暂无可用工具")
    fireEvent.keyDown(callsDlg, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Open Long Tasks dialog and close
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "长任务契约" }))
    const tasksDlg = await screen.findByRole("dialog", { name: "长任务契约" })
    await within(tasksDlg).findByLabelText("提交任务工具")
    fireEvent.keyDown(tasksDlg, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Refresh source: error then success
    failRefresh = true
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "刷新工具" }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    failRefresh = false
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "刷新工具" }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("success", "MCP 工具列表已刷新")
    )

    // Toggle disable: cancel, then error, then success, then re-enable
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "禁用" }))
    const c1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(c1).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    failToggle = true
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "禁用" }))
    const c2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(c2).getByRole("button", { name: "禁用" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    failToggle = false
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "禁用" }))
    const c3 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(c3).getByRole("button", { name: "禁用" }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("success", "工具来源已禁用")
    )

    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "启用" }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("success", "工具来源已启用")
    )

    // Delete source: cancel, then error, then success -> shows 还没有工具
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除来源" }))
    const d1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(d1).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    failDelete = true
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除来源" }))
    const d2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(d2).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    failDelete = false
    openSourceMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除来源" }))
    const d3 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(d3).getByRole("button", { name: "删除" }))
    await screen.findByText("还没有工具")

    // Switch to Skills tab -> test removeSkill error & empty-state 新建技能 button
    fireEvent.click(screen.getByRole("button", { name: "技能" }))
    await screen.findByRole("button", { name: "ErrSkill" })
    const skMenu = screen.getByRole("button", { name: "管理技能 ErrSkill" })
    fireEvent.pointerDown(skMenu, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    const sd1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(sd1).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    deleteSkillFail = false
    fireEvent.pointerDown(skMenu, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    const sd2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(sd2).getByRole("button", { name: "删除" }))
    await screen.findByText("还没有可用的技能")

    fireEvent.click(screen.getByRole("button", { name: "新建技能" }))
    await screen.findByRole("dialog")
  })
})
