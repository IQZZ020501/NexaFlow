/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { LlmPage } from "@/components/llm/llm-page"
import type { RegisteredModel } from "@/lib/api/llm"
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

function makeModel(overrides: Partial<RegisteredModel> = {}): RegisteredModel {
  return {
    id: "model-1",
    workspace_id: "ws-1",
    folder_id: null,
    name: "Alpha",
    provider: "model_openai_provider",
    provider_type: "openai_compatible",
    model_type: "LLM",
    model_name: "gpt-4o",
    status: "active",
    credential: { api_base: "https://api.example.com" },
    api_base: "https://api.example.com",
    has_api_key: true,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: "****1234",
    meta: {},
    created_by_user_id: "u-1",
    created_at: "2026-09-02T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  }
}

const PROVIDERS = [
  {
    provider: "model_openai_provider",
    name: "OpenAI",
    provider_type: "openai_compatible",
    icon: "",
    model_types: ["LLM", "STT", "IMAGE", "EMBEDDING"],
    default_api_base: "https://api.openai.com/v1",
  },
  {
    provider: "model_azure_provider",
    name: "Azure",
    provider_type: "azure",
    icon: "/azure.svg",
    model_types: ["STT", "LLM"],
    default_api_base: "",
  },
  {
    provider: "model_volcanic_engine_provider",
    name: "Volcanic",
    provider_type: "volcanic",
    icon: "",
    model_types: ["STT"],
    default_api_base: "",
  },
  {
    provider: "model_wenxin_provider",
    name: "Wenxin",
    provider_type: "wenxin",
    icon: "",
    model_types: ["STT"],
    default_api_base: "",
  },
  {
    provider: "aliyun_bai_lian_model_provider",
    name: "BaiLian",
    provider_type: "bailian",
    icon: "",
    model_types: ["STT"],
    default_api_base: "",
  },
]

beforeEach(() => {
  Object.assign(session, makeSession())
  session.notify = mock(() => undefined)
})

afterEach(() => {
  cleanup()
})

describe("LlmPage coverage", () => {
  test("renders null without token/me and empty state without selectedWorkspaceId", () => {
    Object.assign(session, makeSession({ token: "", me: null }))
    const first = renderPage(<LlmPage />)
    expect(first.container.innerHTML).toBe("")
    first.unmount()

    Object.assign(session, makeSession({ selectedWorkspaceId: "" }))
    globalThis.fetch = (async () => jsonResponse([])) as unknown as typeof fetch
    renderPage(<LlmPage />)
    expect(screen.getByText("未选择工作空间")).toBeTruthy()
  })

  test("handles catalog failure, empty provider picker, empty visibility states, and provider/search filtering", async () => {
    const notify = mock(() => undefined)
    session.notify = notify
    let catalogFails = true
    let modelsList: RegisteredModel[] = []

    globalThis.fetch = (async (input) => {
      const url = String(input)
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/model-providers")) {
        if (catalogFails) return jsonResponse({ detail: "Catalog down" }, 500)
        return jsonResponse(PROVIDERS)
      }
      if (url.includes("/models")) return jsonResponse(modelsList)
      return jsonResponse([])
    }) as typeof fetch

    const view = renderPage(<LlmPage />)
    await screen.findByText("还没有模型")
    expect(notify).toHaveBeenCalled()

    // Open provider picker with empty catalog
    fireEvent.click(screen.getAllByRole("button", { name: "接入模型" })[0])
    expect(await screen.findByText("暂无可用供应商")).toBeTruthy()
    view.unmount()

    // Now return providers + empty models to check personal/workspace empty states
    catalogFails = false
    session.me.user.is_global_admin = false
    session.me.memberships[0].role = "member"
    const view2 = renderPage(<LlmPage />)
    await screen.findByText("还没有模型")

    const scopeBtn = screen.getByRole("button", { name: "模型范围" })
    fireEvent.pointerDown(scopeBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: "我的模型" }))
    await screen.findByText("还没有个人模型")

    fireEvent.pointerDown(scopeBtn)
    fireEvent.click(await screen.findByRole("menuitem", { name: "工作空间共享" }))
    await screen.findByText("暂无工作空间共享模型")
    expect(screen.getByRole("button", { name: "接入个人模型" })).toBeTruthy()
    view2.unmount()

    // Now render models with brand icon, img icon, fallback icon, bedrock, disabled, and filter by provider
    session.me.user.is_global_admin = true
    session.me.memberships[0].role = "admin"
    modelsList = [
      makeModel({
        id: "m-openai",
        name: "OpenAI Model",
        provider: "model_openai_provider",
        status: "active",
      }),
      makeModel({
        id: "m-azure",
        name: "Azure Model",
        provider: "model_azure_provider",
        provider_type: "bedrock",
        api_base: "",
        api_key_hint: null,
        status: "disabled",
        model_type: "CUSTOM_TYPE",
      }),
    ]
    renderPage(<LlmPage />)
    await screen.findByText("OpenAI Model")
    expect(screen.getByText("Azure Model")).toBeTruthy()
    expect(screen.getByText("已停用")).toBeTruthy()
    expect(screen.getByText("环境凭据")).toBeTruthy()
    expect(screen.getByText("默认连接")).toBeTruthy()

    // Filter by provider
    const providerFilter = screen.getByRole("button", { name: "全部供应商" })
    fireEvent.pointerDown(providerFilter)
    fireEvent.click(await screen.findByRole("menuitem", { name: "Azure" }))
    expect(screen.queryByText("OpenAI Model")).toBeNull()
    expect(screen.getByText("Azure Model")).toBeTruthy()

    // Search no match -> 没有匹配的模型
    fireEvent.change(screen.getByPlaceholderText("搜索模型、供应商或 API URL..."), {
      target: { value: "non-existent" },
    })
    expect(screen.getByText("没有匹配的模型")).toBeTruthy()

    // Reset search and provider filter
    fireEvent.change(screen.getByPlaceholderText("搜索模型、供应商或 API URL..."), {
      target: { value: "" },
    })
    fireEvent.pointerDown(screen.getByRole("button", { name: "Azure" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "全部供应商" }))
    expect(screen.getByText("OpenAI Model")).toBeTruthy()
  })

  test("handles loadMoreModels failure, delete cancel/error/success, and single & batch move dialog", async () => {
    const notify = mock(() => undefined)
    session.notify = notify
    let deleteAttempt = 0
    let loadMoreFails = true
    const fifty = Array.from({ length: 50 }, (_, i) =>
      makeModel({ id: `m-${i}`, name: `Model ${i}` })
    )

    globalThis.fetch = (async (input, init) => {
      const url = String(input)
      if (url.includes("/resource-folders")) {
        return jsonResponse([
          {
            id: "f-1",
            workspace_id: "ws-1",
            resource_type: "model",
            parent_id: null,
            name: "Folder One",
            created_by_user_id: "u-1",
            created_at: "2026-09-01T00:00:00Z",
            updated_at: "2026-09-01T00:00:00Z",
          },
        ])
      }
      if (url.includes("/model-providers")) return jsonResponse(PROVIDERS)
      if (url.includes("/models/move")) return jsonResponse({ moved: 1 })
      if (init?.method === "DELETE" && url.includes("/models/")) {
        deleteAttempt += 1
        if (deleteAttempt === 1) return jsonResponse({ detail: "In use" }, 400)
        return new Response(null, { status: 204 })
      }
      if (url.includes("/models")) {
        const offset = Number(new URL(url, "http://localhost").searchParams.get("offset") ?? "0")
        if (offset > 0) {
          if (loadMoreFails) {
            loadMoreFails = false
            return jsonResponse({ detail: "Page fail" }, 500)
          }
          return jsonResponse([makeModel({ id: "m-50", name: "Model 50" })])
        }
        return jsonResponse(fifty)
      }
      return jsonResponse([])
    }) as typeof fetch

    renderPage(<LlmPage />)
    await screen.findByText("Model 0")

    // Trigger load more failure then success
    const loadMoreBtn = await screen.findByRole("button", { name: "加载更多" })
    fireEvent.click(loadMoreBtn)
    await waitFor(() => expect(notify).toHaveBeenCalled())
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }))
    await screen.findByText("Model 50")

    // Open more menu on Model 0 -> delete -> cancel
    const card0 = screen
      .getByText("Model 0")
      .closest<HTMLElement>("[data-slot='resource-card']")!
    fireEvent.pointerDown(within(card0).getByRole("button", { name: "更多" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除模型" }))
    const confirmDlg1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDlg1).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Delete -> confirm -> server fails
    fireEvent.pointerDown(within(card0).getByRole("button", { name: "更多" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除模型" }))
    const confirmDlg2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDlg2).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(deleteAttempt).toBe(1))
    expect(screen.getByText("Model 0")).toBeTruthy()

    // Delete -> confirm -> server succeeds
    fireEvent.pointerDown(within(card0).getByRole("button", { name: "更多" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除模型" }))
    const confirmDlg3 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDlg3).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(screen.queryByText("Model 0")).toBeNull())

    // Single move via card menu -> open and move to Folder One
    const card1 = screen
      .getByText("Model 1")
      .closest<HTMLElement>("[data-slot='resource-card']")!
    fireEvent.pointerDown(within(card1).getByRole("button", { name: "更多" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到文件夹" }))
    const moveDialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(moveDialog).getByRole("button", { name: "Folder One" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Batch manage -> select Model 2 -> move -> click Folder One
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 Model 2" }))
    fireEvent.click(screen.getByRole("button", { name: "移动到文件夹" }))
    const batchDialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(batchDialog).getByRole("button", { name: "Folder One" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  test("exercises model dialog: type switching, STT provider hints, credential errors, invalid JSON, IMAGE create/update, and status change", async () => {
    const notify = mock(() => undefined)
    session.notify = notify
    let failBaseModels = false
    let failCreds = false
    const storedModels: RegisteredModel[] = [makeModel()]

    globalThis.fetch = (async (input, init) => {
      const url = String(input)
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/model-providers/base-models")) {
        if (failBaseModels) return jsonResponse({ detail: "Base fail" }, 500)
        return jsonResponse([
          { name: "gpt-4o", desc: "GPT-4o", model_type: "LLM" },
          { name: "dall-e-3", desc: "DALL-E 3", model_type: "IMAGE" },
        ])
      }
      if (url.includes("/model-providers/credential-form")) {
        if (failCreds) return jsonResponse({ detail: "Cred fail" }, 500)
        return jsonResponse([
          {
            field: "api_base",
            input_type: "TextInput",
            required: false,
            default_value: "https://default.test",
          },
          {
            field: "api_key",
            input_type: "PasswordInput",
            required: false,
          },
        ])
      }
      if (url.includes("/model-providers")) return jsonResponse(PROVIDERS)
      if (init?.method === "POST" && url.includes("/models")) {
        const body = JSON.parse(String(init.body))
        const created = makeModel({
          id: "m-new-img",
          name: body.name,
          model_type: body.model_type,
          model_name: body.model_name,
          visibility: body.visibility,
        })
        storedModels.push(created)
        return jsonResponse(created)
      }
      if (init?.method === "PATCH" && url.includes("/models/")) {
        const body = JSON.parse(String(init.body))
        const updated = makeModel({
          id: "m-new-img",
          name: body.name,
          model_type: body.model_type,
          model_name: body.model_name,
          status: body.status,
          visibility: body.visibility,
        })
        const idx = storedModels.findIndex((m) => m.id === updated.id)
        if (idx >= 0) storedModels[idx] = updated
        return jsonResponse(updated)
      }
      if (url.includes("/models")) return jsonResponse(storedModels)
      return jsonResponse([])
    }) as typeof fetch

    renderPage(<LlmPage />)
    await screen.findByText("Alpha")

    // Filter to workspace first so creating a personal IMAGE model triggers visibilityFilter switch
    const scopeBtn = screen.getByRole("button", { name: "模型范围" })
    fireEvent.pointerDown(scopeBtn, { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "工作空间共享" }))
    await screen.findByText("Alpha")

    // Open create model -> pick OpenAI
    fireEvent.click(screen.getByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /OpenAI/ }))
    const dialog = await screen.findByRole("dialog", { name: "接入模型" })
    const d = within(dialog)

    // Wait for TextInput credential field with default_value
    const apiBaseInput = (await d.findByLabelText("API URL")) as HTMLInputElement
    expect(apiBaseInput.value).toBe("https://default.test")

    // Pick base model from dropdown
    fireEvent.pointerDown(d.getByRole("button", { name: "基础模型" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "gpt-4o" }))

    // Switch model type to STT -> test Azure / Volcanic / Wenxin / BaiLian STT hints
    fireEvent.pointerDown(d.getByLabelText("模型类型"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "语音转文字" }))
    await d.findByText("需要支持 OpenAI 兼容的音频转写接口。")

    for (const [providerName, expectedHint] of [
      ["Azure", "填写语音识别模型的部署名称。"],
      ["Volcanic", "填写已开通的语音资源 ID，使用新版语音控制台的 API Key。"],
      ["Wenxin", "填写短语音识别的 dev_pid 和语音服务的 API Key。"],
      ["BaiLian", "选择通义千问语音识别模型，API URL 请使用对应地域的兼容地址。"],
    ] as const) {
      fireEvent.pointerDown(d.getByLabelText("供应商"), { button: 0 })
      fireEvent.click(await screen.findByRole("menuitem", { name: providerName }))
      await d.findByText(expectedHint)
    }

    // Switch back to OpenAI and test failed baseModels & credentialForm
    failBaseModels = true
    failCreds = true
    fireEvent.pointerDown(d.getByLabelText("供应商"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenAI" }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    failBaseModels = false
    failCreds = false

    // Switch model type to EMBEDDING (sets request_params_json to "{}") then IMAGE
    fireEvent.pointerDown(d.getByLabelText("模型类型"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "向量模型" }))
    fireEvent.pointerDown(d.getByLabelText("模型类型"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "生图模型" }))

    // Select personal visibility (different from current "workspace" filter!)
    fireEvent.click(d.getByRole("radio", { name: /仅自己/ }))
    fireEvent.change(d.getByLabelText("名称"), { target: { value: "My Image" } })
    fireEvent.change(d.getByRole("textbox", { name: "基础模型" }), {
      target: { value: "dall-e-3" },
    })

    // Enter invalid JSON in request_params -> shows validation error
    const paramsBox = d.getByLabelText("额外请求参数")
    fireEvent.change(paramsBox, { target: { value: "[1, 2]" } })
    fireEvent.submit(dialog.querySelector("form")!)
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "error",
        "额外请求参数必须是有效的 JSON 对象。"
      )
    )

    // Fix JSON and submit IMAGE model
    fireEvent.change(paramsBox, { target: { value: '{"size":"1024x1024"}' } })
    fireEvent.submit(dialog.querySelector("form")!)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(notify).toHaveBeenCalledWith("success", "生图模型已添加")

    // Edit the created IMAGE model and change status to disabled
    const imgCard = (await screen.findByText("My Image")).closest<HTMLElement>(
      "[data-slot='resource-card']"
    )!
    fireEvent.click(within(imgCard).getByRole("button", { name: "编辑" }))
    const editDlg = await screen.findByRole("dialog", { name: "编辑模型" })
    const ed = within(editDlg)
    fireEvent.pointerDown(ed.getByRole("button", { name: "状态" }), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "已停用" }))
    fireEvent.submit(editDlg.querySelector("form")!)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(notify).toHaveBeenCalledWith("success", "生图模型已更新")

    // Open edit again and click Cancel to exercise onOpenChange(false)
    const imgCard2 = screen
      .getByText("My Image")
      .closest<HTMLElement>("[data-slot='resource-card']")!
    fireEvent.click(within(imgCard2).getByRole("button", { name: "编辑" }))
    const editDlg2 = await screen.findByRole("dialog", { name: "编辑模型" })
    fireEvent.click(within(editDlg2).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
