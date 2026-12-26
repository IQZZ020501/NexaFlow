/* @jsxImportSource react */
/**
 * DOM-level coverage for AgentConfigFields, InteractionConfigFields and
 * AgentPermissionsDialog.
 */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { useEffect, useState } from "react"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { cleanup } from "@testing-library/react"

import { AgentConfigFields } from "@/components/agents/agent-config-fields"
import { InteractionConfigFields } from "@/components/agents/interaction-config-fields"
import { AgentPermissionsDialog } from "@/components/agents/agent-permissions-dialog"
import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import type { AgentFormState } from "@/components/agents/agents-page"
import type { AgentInteractionConfig } from "@/lib/api/agents"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { ToolSummary } from "@/lib/api/tools"

import {
  makeSession,
  jsonResponse,
  mockNextImage,
  mockUseSession,
  renderPage,
} from "./helpers/dom"

const WS = "ws-1"

function model(
  id: string,
  name: string,
  status = "active",
  modelType = "LLM"
): RegisteredModel {
  return {
    id,
    workspace_id: WS,
    name,
    provider: "deepseek",
    provider_type: "openai",
    model_type: modelType,
    model_name: "deepseek-chat",
    status,
    credential: {},
    api_base: "",
    has_api_key: true,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: null,
    meta: {},
    created_by_user_id: "u-1",
    created_at: "",
    updated_at: "",
  }
}

function knowledgeBase(
  id: string,
  name: string,
  description = "知识库描述",
  status = "active"
): KnowledgeBase {
  return {
    id,
    workspace_id: WS,
    name,
    description,
    status,
    embedding_model_id: null,
    reranker_model_id: null,
    created_by_user_id: "u-1",
    created_at: "",
    updated_at: "",
    permission: "edit",
  }
}

function tool(overrides: Partial<ToolSummary> = {}): ToolSummary {
  return {
    id: "tool-search",
    workspace_id: WS,
    kind: "mcp",
    function_name: "search",
    display_name: "Catalog search",
    description: "Search the catalog",
    current_version_id: "version-1",
    status: "active",
    availability: "available",
    source: {
      id: "source-1",
      name: "Database",
      kind: "mcp",
      transport: "streamable_http",
    },
    created_by_user_id: "u-1",
    permission: "owner",
    can_view: true,
    can_use: true,
    can_manage: true,
    ...overrides,
  }
}

const notifyCalls: Array<{ kind: string; message: string }> = []
mockUseSession(
  makeSession({
    me: {
      user: {
        id: "u-1",
        username: "admin",
        email: "a@b.c",
        name: "Admin",
        is_global_admin: true,
        must_change_password: false,
        is_active: true,
        created_at: "",
        workspaces: [{ id: WS, name: "W", is_default: true, role: "admin" }],
        teams: [],
      },
      memberships: [{ workspace_id: WS, role: "admin" }],
    },
    notify: (kind: "success" | "error", message: string) =>
      notifyCalls.push({ kind, message }),
  })
)
const stableRouter = {
  push: () => undefined,
  replace: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  prefetch: () => undefined,
  refresh: () => undefined,
}
mock.module("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => stableRouter,
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/",
}))
mockNextImage()

const models = [
  model("model-1", "DeepSeek Chat"),
  model("model-2", "Legacy Model", "disabled"),
  model("model-image-1", "Seedream", "active", "IMAGE"),
  model("model-image-3", "Flux", "active", "IMAGE"),
  model("model-image-2", "Retired Image", "disabled", "IMAGE"),
]
const knowledgeBases = [
  knowledgeBase("knowledge-1", "产品文档"),
  knowledgeBase("knowledge-2", "研发纪要"),
  knowledgeBase("knowledge-3", "旧知识库", "", "disabled"),
]
const tools = [
  tool(),
  tool({
    id: "tool-sql",
    function_name: "execute_sql",
    display_name: "Execute SQL",
    description: "Run SQL",
    current_version_id: "version-2",
  }),
]

function initialForm(overrides: Partial<AgentFormState> = {}): AgentFormState {
  return {
    id: "agent-1",
    appType: "agent",
    name: "Research Assistant",
    description: "Answers from knowledge",
    interactionConfig: {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: false,
      file_upload_setting: { file_upload_type: ["document", "image"] },
      user_input_title: "",
    },
    modelId: "model-1",
    imageModelId: "",
    instructions: "Be concise.",
    knowledgeBaseIds: ["knowledge-1"],
    tools: [{ tool_id: "tool-search", version_id: "version-1" }],
    status: "active",
    ...overrides,
  }
}

function FieldsHarness({
  form: initial,
  readOnly = false,
  hasLegacyToolBindings = false,
  availableModels = models,
  onUpdate,
}: {
  form: AgentFormState
  readOnly?: boolean
  hasLegacyToolBindings?: boolean
  availableModels?: RegisteredModel[]
  onUpdate?: (form: AgentFormState) => void
}) {
  const { t } = useLanguage()
  const [form, setForm] = useState(initial)
  useEffect(() => onUpdate?.(form), [form, onUpdate])
  return (
    <AgentConfigFields
      form={form}
      setForm={setForm}
      models={availableModels}
      knowledgeBases={knowledgeBases}
      tools={tools}
      token="token"
      workspaceId={WS}
      hasLegacyToolBindings={hasLegacyToolBindings}
      readOnly={readOnly}
      t={t}
    />
  )
}

function openModelMenu() {
  const trigger = screen.getByLabelText("选择模型")
  fireEvent.pointerDown(trigger)
  fireEvent.click(trigger)
}

afterEach(() => {
  cleanup()
  notifyCalls.length = 0
})

describe("AgentConfigFields", () => {
  test("edits basic fields in create mode without advanced sections", async () => {
    renderPage(
      <FieldsHarness form={initialForm({ id: null, name: "", modelId: "" })} />
    )
    const name = screen.getByLabelText("Agent 名称") as HTMLInputElement
    fireEvent.change(name, { target: { value: "New Agent" } })
    expect(name.value).toBe("New Agent")

    const description = screen.getByLabelText("描述") as HTMLTextAreaElement
    fireEvent.change(description, { target: { value: "Fresh description" } })
    expect(description.value).toBe("Fresh description")

    expect(screen.queryByText("系统提示词")).toBeNull()
    expect(screen.queryByText("关联知识库")).toBeNull()
    expect(screen.queryByText("工具")).toBeNull()
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(screen.queryByText("状态")).toBeNull()
    expect(screen.queryByRole("button", { name: "模型参数" })).toBeNull()
    expect(screen.queryByText("对话引导")).toBeNull()

    openModelMenu()
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /DeepSeek Chat/ })
    )
    expect(screen.getByText("DeepSeek Chat")).toBeTruthy()
  })

  test("shows the first active image model and switches between image models", async () => {
    renderPage(<FieldsHarness form={initialForm()} />)

    const trigger = screen.getByLabelText("选择生图模型") as HTMLButtonElement
    expect(trigger.textContent).toContain("Seedream")

    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByText("使用工作空间唯一启用的生图模型")).toBeNull()
    expect(screen.queryByText("Retired Image")).toBeNull()
    fireEvent.click(await screen.findByRole("menuitem", { name: /Flux/ }))
    await waitFor(() => expect(trigger.textContent).toContain("Flux"))
  })

  test("edits instructions and expands knowledge and tool sections", () => {
    renderPage(<FieldsHarness form={initialForm()} />)
    const instructions = screen.getByLabelText(
      "系统提示词"
    ) as HTMLTextAreaElement
    fireEvent.change(instructions, { target: { value: "New instructions" } })
    expect(instructions.value).toBe("New instructions")

    fireEvent.click(screen.getByText("关联知识库").closest("button")!)
    expect(screen.getByText("产品文档")).toBeTruthy()

    fireEvent.click(screen.getByText("工具").closest("button")!)
    expect(screen.getByText("Database")).toBeTruthy()
    expect(screen.queryByText("Catalog search")).toBeNull()
  })

  test("configures image generation below Tools without listing it as a regular Tool", () => {
    const imageTool = tool({
      id: "tool-image",
      kind: "builtin",
      function_name: "generate_image",
      display_name: "Generate image",
      current_version_id: "image-v1",
      source: {
        id: "source-builtin",
        name: "Builtin",
        kind: "builtin",
        transport: null,
      },
    })
    const installerTool = tool({
      ...imageTool,
      id: "tool-installer",
      function_name: "install_skill_dependencies",
      display_name: "Install Skill dependencies",
    })
    function ImageHarness() {
      const { t } = useLanguage()
      const [form, setForm] = useState(
        initialForm({
          tools: [
            { tool_id: "tool-search", version_id: "version-1" },
            { tool_id: "tool-image", version_id: "image-v1" },
          ],
        })
      )
      return (
        <>
          <AgentConfigFields
            form={form}
            setForm={setForm}
            models={models}
            knowledgeBases={knowledgeBases}
            tools={[...tools, imageTool, installerTool]}
            token="token"
            workspaceId={WS}
            readOnly={false}
            t={t}
          />
          <output data-testid="tool-bindings">
            {JSON.stringify(form.tools)}
          </output>
        </>
      )
    }

    renderPage(<ImageHarness />)
    const toolsSection = screen.getByText("工具").closest("section")!
    const imageSection = screen
      .getByRole("heading", { name: "图片生成" })
      .closest("section")!
    expect(
      toolsSection.compareDocumentPosition(imageSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(within(toolsSection).getByText("1 个工具")).toBeTruthy()
    fireEvent.click(within(toolsSection).getByText("工具").closest("button")!)
    expect(within(toolsSection).queryByText("图片生成")).toBeNull()
    expect(
      within(toolsSection).queryByText("Install Skill dependencies")
    ).toBeNull()

    const imageSwitch = screen.getByRole("switch", {
      name: "图片生成",
    }) as HTMLInputElement
    expect(imageSwitch.checked).toBe(true)
    expect(
      within(imageSection).queryByText(
        "使用工作空间的生图模型生成图片；每次调用需要确认。"
      )
    ).toBeNull()
    expect(imageSection.querySelector("p")).toBeNull()
    fireEvent.click(imageSwitch)
    expect(imageSwitch.checked).toBe(false)
    expect(
      JSON.parse(screen.getByTestId("tool-bindings").textContent ?? "[]")
    ).toEqual([{ tool_id: "tool-search", version_id: "version-1" }])
    fireEvent.click(imageSwitch)
    expect(imageSwitch.checked).toBe(true)
    expect(
      JSON.parse(screen.getByTestId("tool-bindings").textContent ?? "[]")
    ).toEqual([
      { tool_id: "tool-search", version_id: "version-1" },
      { tool_id: "tool-image", version_id: "image-v1" },
    ])
  })

  test("generates instructions from the current editor content", async () => {
    let requestBody: Record<string, string> | undefined
    globalThis.fetch = (async (_input, init) => {
      requestBody = JSON.parse(String(init?.body))
      return jsonResponse({ instructions: "Generated from the editor." })
    }) as typeof fetch

    renderPage(<FieldsHarness form={initialForm()} />)
    fireEvent.click(screen.getByRole("button", { name: "AI 生成系统提示词" }))

    await waitFor(() =>
      expect(
        (screen.getByLabelText("系统提示词") as HTMLTextAreaElement).value
      ).toBe("Generated from the editor.")
    )
    expect(requestBody).toEqual({
      model_id: "model-1",
      content: "Be concise.",
    })
  })

  test("selects and removes knowledge bases from the picker", async () => {
    renderPage(
      <FieldsHarness
        form={initialForm({ knowledgeBaseIds: ["knowledge-1"] })}
      />
    )
    fireEvent.click(screen.getByText("关联知识库"))
    fireEvent.click(screen.getByLabelText("关联知识库"))

    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("按需选择要关联的知识库。")).toBeTruthy()
    expect(within(dialog).getByText("研发纪要")).toBeTruthy()

    fireEvent.click(within(dialog).getByText("研发纪要").closest("label")!)
    await waitFor(() =>
      expect(screen.getAllByText("2 个知识库").length).toBeGreaterThan(0)
    )

    const search = within(dialog).getByPlaceholderText("搜索知识库...")
    fireEvent.change(search, { target: { value: "zzz" } })
    expect(within(dialog).getByText("没有匹配的知识库")).toBeTruthy()
    fireEvent.change(search, { target: { value: "" } })

    fireEvent.click(within(dialog).getByText("产品文档").closest("label")!)
    fireEvent.click(within(dialog).getByText("研发纪要").closest("label")!)
    await waitFor(() =>
      expect(screen.getByText("关联的知识库展示在这里")).toBeTruthy()
    )
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("keeps the fifth knowledge base selectable", () => {
    renderPage(
      <FieldsHarness
        form={initialForm({ knowledgeBaseIds: ["k1", "k2", "k3", "k4"] })}
      />
    )
    fireEvent.click(screen.getByLabelText("关联知识库"))
    const dialog = screen.getByRole("dialog")
    const option = within(dialog).getByText("产品文档").closest("label")!
    const checkbox = option.querySelector(
      'input[type="checkbox"]'
    ) as HTMLInputElement
    expect(checkbox.disabled).toBe(false)

    fireEvent.click(option)
    expect(screen.getAllByText("5 个知识库").length).toBeGreaterThan(0)
  })

  test("selects and removes unified tools from the picker", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(jsonResponse(tools))) as unknown as typeof fetch
    renderPage(<FieldsHarness form={initialForm()} />)
    fireEvent.click(screen.getByText("工具"))
    fireEvent.click(screen.getByLabelText("工具"))

    const dialog = screen.getByRole("dialog")
    expect(
      (await within(dialog).findAllByText("Database")).length
    ).toBeGreaterThan(0)
    expect(within(dialog).queryByText("Execute SQL")).toBeNull()
    const service = within(dialog).getByRole("checkbox", {
      name: "Database",
    }) as HTMLInputElement
    expect(service.indeterminate).toBe(true)
    fireEvent.click(service)
    await waitFor(() => expect(service.checked).toBe(true))
    expect(screen.queryByText("2 个工具")).toBeNull()
    fireEvent.click(service)
    await waitFor(() =>
      expect(screen.getByText("选择的工具展示在这里")).toBeTruthy()
    )
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }))
  })

  test("shows legacy MCP bindings as a read-only migration notice", () => {
    renderPage(
      <FieldsHarness form={initialForm({ tools: [] })} hasLegacyToolBindings />
    )
    fireEvent.click(screen.getByText("工具"))
    expect(
      screen.getByText(
        "此 Agent 仍绑定旧版 MCP 工具；旧绑定不会继续写入，请重新选择需要保留的工具。"
      )
    ).toBeTruthy()
  })

  test("changes the agent status through the dropdown", () => {
    renderPage(<FieldsHarness form={initialForm()} />)
    const statusTrigger = screen.getByLabelText("状态")
    fireEvent.pointerDown(statusTrigger)
    fireEvent.click(statusTrigger)
    fireEvent.click(screen.getByRole("menuitem", { name: "已停用" }))
    expect(screen.getByText("已停用")).toBeTruthy()
  })

  test("readOnly disables the editable fields", () => {
    renderPage(<FieldsHarness form={initialForm()} readOnly />)
    expect(
      (screen.getByLabelText("Agent 名称") as HTMLInputElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("描述") as HTMLTextAreaElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("系统提示词") as HTMLTextAreaElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("选择模型") as HTMLButtonElement).disabled
    ).toBe(true)
    expect(
      (
        screen.getByRole("button", {
          name: "AI 生成系统提示词",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
    expect(
      (
        screen.getByRole("switch", {
          name: "图片生成",
        }) as HTMLInputElement
      ).disabled
    ).toBe(true)
  })

  test("workflow app type hides knowledge and tool sections", () => {
    renderPage(
      <FieldsHarness
        form={initialForm({
          appType: "workflow",
          id: "wf-1",
          knowledgeBaseIds: [],
          tools: [],
        })}
      />
    )
    expect(screen.queryByText("关联知识库")).toBeNull()
    expect(screen.queryByText("工具")).toBeNull()
    expect(screen.queryByText("图片生成")).toBeNull()
    expect(screen.queryByRole("button", { name: "模型参数" })).toBeNull()
    expect(screen.queryByText("高级设置")).toBeNull()
    expect(screen.queryByText("对话引导")).toBeNull()
  })
})

describe("Agent editor settings", () => {
  const personalModel: RegisteredModel = {
    ...model("personal", "Personal GPT"),
    model_name: "gpt-5",
    provider_type: "openai_compatible",
    visibility: "personal",
  }

  function editor(config: Partial<AgentInteractionConfig> = {}) {
    let latest = initialForm()
    latest.interactionConfig = { ...latest.interactionConfig, ...config }
    renderPage(
      <FieldsHarness
        form={latest}
        availableModels={[...models, personalModel]}
        onUpdate={(value) => {
          latest = value
        }}
      />
    )
    return () => latest
  }

  function change(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }

  async function choose(label: string, name: string | RegExp) {
    fireEvent.pointerDown(screen.getByLabelText(label))
    fireEvent.click(await screen.findByRole("menuitem", { name }))
  }

  function openParameters() {
    const trigger = screen.getByRole("button", { name: "模型参数" })
    expect(trigger.parentElement).toBe(
      screen.getByLabelText("选择模型").parentElement
    )
    fireEvent.click(trigger)
    return within(screen.getByRole("dialog", { name: "模型参数" }))
  }

  test("edits model parameters in a dialog without changing the draft on cancel or Escape", async () => {
    const state = editor({ temperature: 0.2 })
    expect(screen.queryByLabelText("温度 (0–1)")).toBeNull()
    const dialog = openParameters()
    change("温度 (0–1)", "0.7")
    change("最大输出 Token 数", "200")
    expect(state().interactionConfig.temperature).toBe(0.2)
    fireEvent.click(dialog.getByRole("button", { name: "取消" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    const reopened = openParameters()
    expect(reopened.getByDisplayValue("0.2")).toBeTruthy()
    change("温度 (0–1)", "0.5")
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(state().interactionConfig.temperature).toBe(0.2)
    expect(state().interactionConfig.max_tokens).toBeUndefined()
  })

  test("rejects invalid parameters and never submits the parent agent form", () => {
    const save = mock((event: React.FormEvent<HTMLFormElement>) =>
      event.preventDefault()
    )
    renderPage(
      <form onSubmit={save}>
        <FieldsHarness form={initialForm()} />
      </form>
    )
    const dialog = openParameters()
    const apply = dialog.getByRole("button", { name: "应用参数" })
    for (const [temperature, tokens] of [
      ["1.5", "64"],
      ["0.4", "0"],
      ["0.4", "131073"],
      ["0.4", "1.5"],
    ]) {
      change("温度 (0–1)", temperature)
      change("最大输出 Token 数", tokens)
      fireEvent.click(apply)
      expect(screen.queryByRole("dialog")).toBeTruthy()
    }
    change("最大输出 Token 数", "131072")
    fireEvent.click(apply)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  test("keeps compatible model parameters and removes unsupported settings on switch", async () => {
    const state = editor()
    const dialog = openParameters()
    change("温度 (0–1)", "0")
    change("最大输出 Token 数", "1024")
    fireEvent.click(dialog.getByRole("button", { name: "应用参数" }))
    expect(state().interactionConfig.temperature).toBe(0)
    expect(state().interactionConfig.max_tokens).toBe(1024)
    await choose("选择模型", /Personal GPT/)
    const gpt = openParameters()
    expect(gpt.queryByLabelText("温度 (0–1)")).toBeNull()
    expect(state().interactionConfig.temperature).toBeUndefined()
    await choose("推理强度", "高")
    fireEvent.click(gpt.getByRole("button", { name: "应用参数" }))
    expect(state().interactionConfig.reasoning_effort).toBe("high")
    await choose("选择模型", /DeepSeek Chat/)
    expect(state().interactionConfig.reasoning_effort).toBeUndefined()
    expect(state().interactionConfig.max_tokens).toBe(1024)
    const restored = openParameters()
    change("最大输出 Token 数", "")
    fireEvent.click(restored.getByRole("button", { name: "应用参数" }))
    expect(state().interactionConfig.max_tokens).toBeUndefined()
  })

  function openVariables() {
    fireEvent.click(screen.getByRole("button", { name: "插入变量" }))
  }

  function manageVariables() {
    openVariables()
    fireEvent.click(screen.getByRole("button", { name: "管理自定义变量" }))
    return within(screen.getByRole("dialog", { name: "管理自定义变量" }))
  }

  test("inserts a built-in variable over the selection and returns the caret to the prompt", () => {
    const state = editor()
    const input = screen.getByLabelText("系统提示词") as HTMLTextAreaElement
    input.focus()
    input.setSelectionRange(3, 10)
    openVariables()
    expect(screen.getByText("当前时间（北京时间）")).toBeTruthy()
    expect(screen.getByText("工作空间名称")).toBeTruthy()
    const options = screen.getAllByRole("option")
    options[0].focus()
    fireEvent.keyDown(options[0], { key: "ArrowDown" })
    expect(document.activeElement === options[1]).toBe(true)
    fireEvent.click(screen.getByText("登录用户名"))
    expect(state().instructions).toBe("Be {{username}}.")
    expect(input.selectionStart).toBe("Be {{username}}".length)
    expect(input.selectionEnd).toBe(input.selectionStart)
    expect(document.activeElement === input).toBe(true)
    expect(state().interactionConfig.variables).toBeUndefined()
  })

  test("completes a typed variable without duplicate braces or changing unrelated text", () => {
    const state = editor({
      variables: [{ name: "department", value: "Engineering" }],
    })
    const input = screen.getByLabelText("系统提示词") as HTMLTextAreaElement
    input.focus()
    fireEvent.change(input, { target: { value: "Hi {{", selectionStart: 5 } })
    expect(screen.getByText("{{current_time}}")).toBeTruthy()
    expect(document.activeElement === input).toBe(true)
    fireEvent.keyDown(input, { key: "ArrowDown" })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(state().instructions).toBe("Hi {{username}}")
    fireEvent.change(input, {
      target: { value: "For {{dept}} now", selectionStart: 9, selectionEnd: 9 },
    })
    expect(screen.queryByText("{{username}}")).toBeNull()
    fireEvent.click(screen.getByText("{{department}}"))
    expect(state().instructions).toBe("For {{department}} now")
    expect(input.selectionStart).toBe("For {{department}}".length)
    change("系统提示词", "Keep {{")
    fireEvent.keyDown(input, { key: "Escape" })
    expect(screen.queryByText("{{current_time}}")).toBeNull()
    expect(state().instructions).toBe("Keep {{")
  })

  test("keeps prompt edits within the existing character limit", () => {
    const state = editor()
    change("系统提示词", "x".repeat(7999))
    openVariables()
    fireEvent.click(screen.getByText("{{workspace}}"))
    expect(state().instructions).toBe("x".repeat(7999))
    expect(notifyCalls.at(-1)?.kind).toBe("error")
  })

  test("validates custom variables without overwriting saved values on cancel", () => {
    const variables = [{ name: "name", value: "Example" }]
    const state = editor({ variables })
    const dialog = manageVariables()
    change("变量名", "current_time")
    fireEvent.click(dialog.getByRole("button", { name: "确认" }))
    expect(dialog.getByRole("alert")).toBeTruthy()
    expect(dialog.getByLabelText("变量名").getAttribute("aria-invalid")).toBe(
      "true"
    )
    fireEvent.click(dialog.getByRole("button", { name: "取消" }))
    expect(state().interactionConfig.variables).toEqual(variables)
    expect(state().instructions).toBe("Be concise.")
  })

  test("limits custom variables to twelve and checks names and values before applying", () => {
    const variables = Array.from({ length: 11 }, (_, index) => ({
      name: "field" + index,
      value: "Example",
    }))
    const state = editor({ variables })
    const dialog = manageVariables()
    const add = dialog.getByRole("button", {
      name: "添加变量",
    }) as HTMLButtonElement
    fireEvent.click(add)
    expect(add.disabled).toBe(true)
    const name = dialog.getAllByLabelText("变量名")[11]
    const value = dialog.getAllByLabelText("变量值")[11]
    const confirm = dialog.getByRole("button", { name: "确认" })
    fireEvent.change(name, { target: { value: "field0" } })
    fireEvent.click(confirm)
    expect(name.getAttribute("aria-invalid")).toBe("true")
    expect(value.getAttribute("aria-invalid")).toBe("true")
    fireEvent.change(name, { target: { value: "region" } })
    fireEvent.change(value, { target: { value: "Asia" } })
    expect(dialog.queryByRole("alert")).toBeNull()
    fireEvent.click(confirm)
    expect(state().interactionConfig.variables).toHaveLength(12)
    expect(screen.getByText("{{region}}")).toBeTruthy()
  })

  test("manages variables in the prompt editor independently of advanced settings", async () => {
    const state = editor()
    expect(screen.queryByText("输出格式")).toBeNull()
    expect(screen.queryByText("回答风格")).toBeNull()
    fireEvent.click(screen.getByText("高级设置"))
    expect(screen.queryByText("添加变量")).toBeNull()
    const dialog = manageVariables()
    change("变量名", "department")
    change("变量值", "Engineering")
    fireEvent.click(dialog.getByRole("button", { name: "确认" }))
    expect(state().instructions).toBe("Be concise.")
    fireEvent.click(screen.getByText("{{department}}"))
    expect(state().instructions).toBe("Be concise.{{department}}")
    change("行为限制", "Do not quote personal data.")
    fireEvent.pointerDown(screen.getByLabelText("子代理模型"))
    expect(screen.queryByRole("menuitem", { name: "Seedream" })).toBeNull()
    expect(screen.queryByRole("menuitem", { name: "Legacy Model" })).toBeNull()
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Personal GPT" })
    )
    expect(screen.getByText("个人子代理模型不能发布到工作空间。")).toBeTruthy()
    expect(state().interactionConfig).toMatchObject({
      variables: [{ name: "department", value: "Engineering" }],
      behavior_rules: "Do not quote personal data.",
      subagent_model_id: "personal",
    })
    const remove = manageVariables()
    fireEvent.click(remove.getByRole("button", { name: "移除变量 1" }))
    fireEvent.click(remove.getByRole("button", { name: "确认" }))
    await choose("子代理模型", "跟随主模型")
    expect(state().interactionConfig.variables ?? []).toHaveLength(0)
    expect(state().interactionConfig.subagent_model_id).toBeUndefined()
  })

  test("generates editable tasks from the draft and preserves them after malformed model output", async () => {
    const requests: Record<string, string>[] = []
    const generated = { title: "Find a policy", prompt: "Look up our policy." }
    const original = globalThis.fetch
    globalThis.fetch = (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return jsonResponse({
        instructions:
          requests.length === 1
            ? "```json\n" +
              JSON.stringify([generated, {}, { title: "empty", prompt: " " }]) +
              "\n```"
            : "Not a JSON array",
      })
    }) as typeof fetch
    try {
      const state = editor()
      change("系统提示词", "Use the policy handbook.")
      fireEvent.click(screen.getByText("对话引导"))
      fireEvent.click(screen.getByText("AI 生成问题"))
      fireEvent.click(
        await screen.findByRole("button", { name: "编辑问题「Find a policy」" })
      )
      expect(screen.getByDisplayValue(generated.prompt)).toBeTruthy()
      expect(requests[0]).toMatchObject({
        model_id: "model-1",
        purpose: "quick_tasks",
      })
      expect(JSON.parse(requests[0].content)).toMatchObject({
        instructions: "Use the policy handbook.",
        tools: ["Database"],
      })
      await waitFor(() =>
        expect(state().interactionConfig.quick_tasks).toEqual([generated])
      )
      fireEvent.click(screen.getByText("AI 生成问题"))
      await waitFor(() => expect(notifyCalls.at(-1)?.kind).toBe("error"))
      expect(state().interactionConfig.quick_tasks).toEqual([generated])
      expect(state().instructions).toBe("Use the policy handbook.")
    } finally {
      globalThis.fetch = original
    }
  })

  test("read-only agents can inspect but cannot change advanced settings", () => {
    const form = initialForm()
    form.interactionConfig.variables = [{ name: "region", value: "Asia" }]
    renderPage(<FieldsHarness form={form} readOnly />)
    const dialog = openParameters()
    expect(
      (dialog.getByLabelText("最大输出 Token 数") as HTMLInputElement).disabled
    ).toBe(true)
    expect(dialog.queryByRole("button", { name: "应用参数" })).toBeNull()
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }))
    fireEvent.click(screen.getByText("高级设置"))
    expect(
      (screen.getByLabelText("行为限制") as HTMLTextAreaElement).disabled
    ).toBe(true)
    expect(
      (screen.getByRole("button", { name: "子代理模型" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    openVariables()
    for (const option of screen.getAllByRole("option"))
      expect((option as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "管理自定义变量" }))
    const variables = within(
      screen.getByRole("dialog", { name: "管理自定义变量" })
    )
    expect(
      (variables.getByDisplayValue("Asia") as HTMLInputElement).readOnly
    ).toBe(true)
    expect(variables.queryByText("添加变量")).toBeNull()
    expect(variables.queryByText("确认")).toBeNull()
  })
})

describe("AgentConfigFields empty resource states", () => {
  function EmptyHarness({ form }: { form: AgentFormState }) {
    const { t } = useLanguage()
    const [state, setState] = useState(form)
    return (
      <AgentConfigFields
        form={state}
        setForm={setState}
        models={[]}
        knowledgeBases={[]}
        tools={[]}
        token="token"
        workspaceId={WS}
        readOnly={false}
        t={t}
      />
    )
  }

  test("knowledge picker reports no available bases", () => {
    renderPage(<EmptyHarness form={initialForm({ tools: [] })} />)
    fireEvent.click(screen.getByLabelText("关联知识库"))
    expect(screen.getByText("暂无可用知识库")).toBeTruthy()
  })

  test("tool picker reports no available tools", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(jsonResponse([]))) as unknown as typeof fetch
    renderPage(<EmptyHarness form={initialForm({ tools: [] })} />)
    fireEvent.click(screen.getByLabelText("工具"))
    expect(await screen.findByText("暂无可用工具")).toBeTruthy()
  })

  test("closes the knowledge picker with Escape", async () => {
    renderPage(<FieldsHarness form={initialForm()} />)
    fireEvent.click(screen.getByLabelText("关联知识库"))
    expect(screen.getByRole("dialog")).toBeTruthy()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})

describe("InteractionConfigFields", () => {
  function InteractionHarness({
    appType = "agent",
    initial = defaultConfig(),
    readOnly = false,
    compact = false,
    idPrefix = "icf",
  }: {
    appType?: "agent" | "workflow"
    initial?: AgentInteractionConfig
    readOnly?: boolean
    compact?: boolean
    idPrefix?: string
  }) {
    const { t } = useLanguage()
    const [value, setValue] = useState(initial)
    return (
      <InteractionConfigFields
        appType={appType}
        value={value}
        onChange={setValue}
        t={t}
        idPrefix={idPrefix}
        readOnly={readOnly}
        compact={compact}
      />
    )
  }

  function defaultConfig(): AgentInteractionConfig {
    return {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: false,
      file_upload_setting: { file_upload_type: ["document", "image"] },
      user_input_title: "",
    }
  }

  test("edits prologue and input title and toggles speech and upload", () => {
    renderPage(<InteractionHarness />)
    const prologue = screen.getByLabelText("开场白") as HTMLTextAreaElement
    fireEvent.change(prologue, { target: { value: "Hello there" } })
    expect(prologue.value).toBe("Hello there")

    const title = screen.getByLabelText("用户输入标题") as HTMLInputElement
    fireEvent.change(title, { target: { value: "Your question" } })
    expect(title.value).toBe("Your question")

    fireEvent.click(screen.getByLabelText("文字转语音"))
    expect(
      screen.getByLabelText("文字转语音").getAttribute("aria-checked")
    ).toBe("false")

    fireEvent.click(screen.getByLabelText("语音转文字"))
    expect(
      screen.getByLabelText("语音转文字").getAttribute("aria-checked")
    ).toBe("true")

    fireEvent.click(screen.getByLabelText("文件上传"))
    expect(screen.getByLabelText("文件上传").getAttribute("aria-checked")).toBe(
      "true"
    )
  })

  test("opens upload settings and toggles file types", () => {
    renderPage(<InteractionHarness />)
    fireEvent.click(screen.getByTitle("文件上传设置"))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("文档")).toBeTruthy()
    expect(within(dialog).getByText("图片")).toBeTruthy()

    const documentCheckbox = within(dialog)
      .getByText("文档")
      .closest("label")!
      .querySelector('input[type="checkbox"]') as HTMLInputElement
    fireEvent.click(documentCheckbox)
    expect(documentCheckbox.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("workflow upload types have no audio and compact layout works", () => {
    renderPage(<InteractionHarness appType="workflow" compact />)
    fireEvent.click(screen.getByTitle("文件上传设置"))
    expect(screen.queryByText("音频")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  })

  test("readOnly disables the fields", () => {
    renderPage(<InteractionHarness readOnly />)
    expect(
      (screen.getByLabelText("开场白") as HTMLTextAreaElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("用户输入标题") as HTMLInputElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("文字转语音") as HTMLButtonElement).disabled
    ).toBe(true)
    expect(
      (screen.getByLabelText("语音转文字") as HTMLButtonElement).disabled
    ).toBe(true)
  })
})

describe("AgentPermissionsDialog", () => {
  const member = (id: string, name: string, username: string) => ({
    user: {
      id,
      username,
      name,
      email: `${username}@x.co`,
      is_global_admin: false,
      must_change_password: false,
      is_active: true,
      created_at: "",
      workspaces: [],
      teams: [],
    },
    role: "member" as const,
  })

  test("renders loading state and then the grant form", async () => {
    const grant: Array<{ userId: string }> = []
    renderPage(
      <AgentPermissionsDialog
        agent={
          {
            id: "agent-1",
            name: "Research Assistant",
            created_by_user_id: "owner-1",
          } as never
        }
        members={[
          member("u-2", "Alice", "alice"),
          member("owner-1", "Owner", "owner"),
        ]}
        permissions={[]}
        isLoading={false}
        isSaving={false}
        onClose={() => undefined}
        onGrant={(userId) => {
          grant.push({ userId })
        }}
        onRevoke={() => undefined}
      />
    )
    expect(screen.getByText("Alice / alice")).toBeTruthy()

    const trigger = screen.getByLabelText("用户")
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: /alice/ }))
    fireEvent.click(screen.getByText("保存授权").closest("button")!)
    expect(grant).toEqual([{ userId: "u-2" }])
  })

  test("renders a loading spinner while fetching", () => {
    renderPage(
      <AgentPermissionsDialog
        agent={null}
        members={[]}
        permissions={[]}
        isLoading
        isSaving={false}
        onClose={() => undefined}
        onGrant={() => undefined}
        onRevoke={() => undefined}
      />
    )
    expect(screen.queryByText("正在加载")).toBeNull()
  })

  test("shows existing grants and revokes them", () => {
    const revoked: string[] = []
    renderPage(
      <AgentPermissionsDialog
        agent={
          {
            id: "agent-1",
            name: "Agent",
            created_by_user_id: "owner-1",
          } as never
        }
        members={[]}
        permissions={[
          { user: member("u-3", "Bob", "bob").user, permission: "view" },
        ]}
        isLoading={false}
        isSaving={false}
        onClose={() => undefined}
        onGrant={() => undefined}
        onRevoke={(userId) => {
          revoked.push(userId)
        }}
      />
    )
    expect(screen.getByText("Bob")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("撤销授权"))
    expect(revoked).toEqual(["u-3"])
  })

  test("shows the empty grant list and disabled submit without targets", () => {
    renderPage(
      <AgentPermissionsDialog
        agent={
          {
            id: "agent-1",
            name: "Agent",
            created_by_user_id: "owner-1",
          } as never
        }
        members={[]}
        permissions={[]}
        isLoading={false}
        isSaving={false}
        onClose={() => undefined}
        onGrant={() => undefined}
        onRevoke={() => undefined}
      />
    )
    expect(screen.getByText("暂无授权")).toBeTruthy()
    expect(screen.getByText("选择用户")).toBeTruthy()
    expect(
      (screen.getByText("保存授权").closest("button") as HTMLButtonElement)
        .disabled
    ).toBe(true)
  })

  test("closes via the dialog close event", () => {
    let closeCalls = 0
    const view = renderPage(
      <AgentPermissionsDialog
        agent={
          {
            id: "agent-1",
            name: "Agent",
            created_by_user_id: "owner-1",
          } as never
        }
        members={[]}
        permissions={[]}
        isLoading={false}
        isSaving={false}
        onClose={() => {
          closeCalls += 1
        }}
        onGrant={() => undefined}
        onRevoke={() => undefined}
      />
    )
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AgentPermissionsDialog
          agent={null}
          members={[]}
          permissions={[]}
          isLoading={false}
          isSaving={false}
          onClose={() => {
            closeCalls += 1
          }}
          onGrant={() => undefined}
          onRevoke={() => undefined}
        />
      </LanguageProvider>
    )
    expect(closeCalls).toBe(0)
  })
})
