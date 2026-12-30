/* @jsxImportSource react */
import { beforeEach, describe, expect, mock, test } from "bun:test"

import { LlmPage } from "@/components/llm/llm-page"
import type { RegisteredModel } from "@/lib/api/llm"
import {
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
const modelListUrls: string[] = []

function model(overrides: Partial<RegisteredModel>): RegisteredModel {
  return {
    id: "model-alpha",
    workspace_id: "ws-1",
    folder_id: null,
    name: "Alpha",
    provider: "model_custom_provider",
    provider_type: "openai_compatible",
    model_type: "LLM",
    model_name: "alpha-chat",
    status: "active",
    credential: {},
    api_base: "https://models.example.com/v1",
    has_api_key: false,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: null,
    meta: {},
    created_by_user_id: "u-1",
    created_at: "2026-09-02T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...overrides,
  }
}

beforeEach(() => {
  Object.assign(session, makeSession())
  modelListUrls.length = 0
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes("/resource-folders")) {
      return Promise.resolve(
        jsonResponse([
          {
            id: "folder-1",
            workspace_id: "ws-1",
            resource_type: "model",
            parent_id: null,
            name: "归档模型",
            created_by_user_id: "u-1",
            created_at: "2026-09-01T00:00:00Z",
            updated_at: "2026-09-01T00:00:00Z",
          },
        ])
      )
    }
    if (url.includes("/model-providers/base-models")) {
      return Promise.resolve(
        jsonResponse([
          { name: "alpha-chat", desc: "Alpha Chat", model_type: "LLM" },
        ])
      )
    }
    if (url.includes("/model-providers/credential-form")) {
      return Promise.resolve(jsonResponse([]))
    }
    if (url.includes("/model-providers")) {
      return Promise.resolve(
        jsonResponse([
          {
            provider: "model_custom_provider",
            name: "Custom",
            provider_type: "openai_compatible",
            icon: "",
            model_types: ["LLM"],
            default_api_base: "",
            integration: {
              adapter: "langchain-openai",
              runtime_sdk: "openai",
              provider_sdk: null,
              api_protocol: "openai_compatible",
              model_catalog: "user_defined",
              docs_url: "https://platform.openai.com/docs/api-reference/chat",
              models_url: "https://platform.openai.com/docs/api-reference/chat",
              verified_at: "2026-09-10",
            },
          },
        ])
      )
    }
    if (url.includes("/models")) {
      modelListUrls.push(url)
      const params = new URL(url, "http://localhost").searchParams
      if (params.get("folder_id") === "folder-1") {
        return Promise.resolve(
          jsonResponse([
            model({
              id: "model-charlie",
              folder_id: "folder-1",
              name: "Charlie",
              model_name: "charlie-chat",
              updated_at: "2026-09-03T00:00:00Z",
            }),
          ])
        )
      }
      const rootModels = [
        model({}),
        model({
          id: "model-bravo",
          name: "Bravo",
          model_name: "bravo-chat",
          created_at: "2026-09-01T00:00:00Z",
          updated_at: "2026-09-02T00:00:00Z",
        }),
      ]
      return Promise.resolve(
        jsonResponse(
          params.get("sort") === "name" ? rootModels : rootModels.reverse()
        )
      )
    }
    return Promise.resolve(jsonResponse([]))
  }) as typeof fetch
})

describe("LlmPage", () => {
  test("searches beyond the first two batches before showing an empty result", async () => {
    const offsets: number[] = []
    const previousFetch = globalThis.fetch
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (!url.pathname.endsWith("/models")) return previousFetch(input, init)
      const offset = Number(url.searchParams.get("offset"))
      offsets.push(offset)
      return jsonResponse(
        offset < 100
          ? Array.from({ length: 50 }, (_, index) =>
              model({ id: String(offset + index), name: `Model ${offset + index}` })
            )
          : [model({ name: "Target" })]
      )
    }) as typeof fetch
    renderPage(<LlmPage />)
    await screen.findByText("Model 0")
    fireEvent.change(screen.getByPlaceholderText("搜索模型、供应商或 API URL..."), {
      target: { value: "Target" },
    })
    expect(screen.queryAllByText("没有匹配的模型")).toHaveLength(0)
    await screen.findByText("Target")
    expect(offsets).toEqual([0, 50, 100])
  })

  test("keeps a failed list distinct from an empty catalog until retry", async () => {
    let calls = 0
    const previousFetch = globalThis.fetch
    globalThis.fetch = (async (input, init) => {
      if (String(input).includes("/models?") && ++calls === 1)
        return jsonResponse({ detail: "Unavailable" }, 503)
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    await waitFor(() => expect(calls).toBe(1))
    expect(screen.queryAllByText("还没有模型")).toHaveLength(0)
    const alert = await screen.findByRole("alert")
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }))
    await screen.findByText("Alpha")
    expect(screen.queryAllByRole("alert")).toHaveLength(0)
    expect(calls).toBe(2)
  })

  test("members can add personal models and only manage their own cards", async () => {
    session.me.user.is_global_admin = false
    session.me.memberships[0].role = "member"
    let submitted: Record<string, unknown> | undefined
    const originalFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/models")) {
        if (init?.method === "POST") {
          submitted = JSON.parse(String(init.body))
          return Promise.resolve(
            jsonResponse(
              model({
                id: "created-mine",
                visibility: "personal",
                name: "Mine",
              })
            )
          )
        }
        return Promise.resolve(
          jsonResponse([
            model({ visibility: "personal", name: "Mine" }),
            model({ id: "shared", name: "Shared", can_manage: false }),
          ])
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    const mine = (await screen.findByText("Mine")).closest<HTMLElement>(
      "[data-slot='resource-card']"
    )!
    const shared = screen
      .getByText("Shared")
      .closest<HTMLElement>("[data-slot='resource-card']")!
    expect(within(mine).getByRole("button", { name: "编辑" })).toBeTruthy()
    expect(within(shared).queryByRole("button", { name: "编辑" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    expect(screen.getAllByRole("checkbox")).toHaveLength(2)
    expect(within(shared).queryByRole("checkbox")).toBeNull()
    expect(shared.getAttribute("role")).not.toBe("button")

    fireEvent.click(screen.getByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /Custom/ }))
    const dialog = await screen.findByRole("dialog", { name: "接入模型" })
    expect(within(dialog).getByText("仅自己")).toBeTruthy()
    expect(within(dialog).queryByRole("radio")).toBeNull()
    expect(within(dialog).queryByText("工作空间共享")).toBeNull()
    fireEvent.change(within(dialog).getByLabelText("名称"), {
      target: { value: "Mine" },
    })
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "基础模型" }),
      { target: { value: "alpha-chat" } }
    )
    fireEvent.submit(dialog.querySelector("form")!)
    await waitFor(() => expect(submitted?.visibility).toBe("personal"))
    expect(submitted?.context_window_tokens).toBeNull()
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  test("administrators choose personal or workspace scope, defaulting to personal", async () => {
    let submitted: Record<string, unknown> | undefined
    const originalFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && String(input).includes("/models")) {
        submitted = JSON.parse(String(init.body))
        return Promise.resolve(
          jsonResponse(
            model({ id: "created-team", name: "Team", visibility: "workspace" })
          )
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    await screen.findByText("Alpha")
    fireEvent.click(screen.getByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /Custom/ }))
    const dialog = await screen.findByRole("dialog", { name: "接入模型" })
    const personal = within(dialog).getByRole("radio", {
      name: /仅自己/,
    }) as HTMLInputElement
    const shared = within(dialog).getByRole("radio", {
      name: /工作空间共享/,
    }) as HTMLInputElement
    expect(personal.checked).toBe(true)
    fireEvent.click(shared)
    expect(shared.checked).toBe(true)
    fireEvent.change(within(dialog).getByLabelText("名称"), {
      target: { value: "Team" },
    })
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "基础模型" }),
      { target: { value: "alpha-chat" } }
    )
    fireEvent.submit(dialog.querySelector("form")!)
    await waitFor(() => expect(submitted?.visibility).toBe("workspace"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  test("filters scope on the server and keeps the scope fixed when editing", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/models")) {
        modelListUrls.push(url)
        return Promise.resolve(
          jsonResponse(
            url.includes("visibility=personal")
              ? [model({ visibility: "personal", name: "Mine" })]
              : [model({})]
          )
        )
      }
      return originalFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    await screen.findByText("Alpha")
    const scope = screen.getByRole("button", { name: "模型范围" })
    expect(scope.textContent).toBe("全部模型")
    expect(scope.nextElementSibling).toBe(
      screen.getByRole("button", { name: "排序" })
    )
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 Alpha" }))
    fireEvent.pointerDown(scope)
    const menu = within(await screen.findByRole("menu"))
    expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent)
    ).toEqual(["全部模型", "我的模型", "工作空间共享"])
    fireEvent.click(menu.getByRole("menuitem", { name: "我的模型" }))
    const heading = await screen.findByText("Mine")
    expect(screen.queryByText("Alpha")).toBeNull()
    expect(
      modelListUrls.some((url) => url.includes("visibility=personal"))
    ).toBe(true)
    expect(scope.textContent).toBe("我的模型")
    expect(screen.queryByRole("checkbox")).toBeNull()
    const card = heading.closest<HTMLElement>("[data-slot='resource-card']")!
    fireEvent.click(within(card).getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑模型" })
    expect(within(dialog).queryByRole("radio")).toBeNull()
    expect(
      within(dialog).getByText(
        "使用范围创建后不可更改，如需其他范围请重新接入。"
      )
    ).toBeTruthy()
  })

  test("sorts models and filters them by directory", async () => {
    renderPage(<LlmPage />)

    await screen.findByText("Bravo")
    const visibleModelNames = () =>
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent)
    expect(visibleModelNames()).toEqual(["Bravo", "Alpha"])

    const sortTrigger = screen.getByRole("button", { name: "排序" })
    fireEvent.pointerDown(sortTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "名称" }))
    await screen.findByText("Alpha")
    expect(visibleModelNames()).toEqual(["Alpha", "Bravo"])

    fireEvent.click(screen.getByRole("button", { name: "归档模型" }))
    await screen.findByText("Charlie")
    expect(visibleModelNames()).toEqual(["Charlie"])
    expect(modelListUrls).toContain(
      "/api/v1/workspaces/ws-1/models?limit=50&offset=0&folder_id=&sort=updated_at"
    )
    expect(modelListUrls).toContain(
      "/api/v1/workspaces/ws-1/models?limit=50&offset=0&folder_id=&sort=name"
    )
    expect(modelListUrls).toContain(
      "/api/v1/workspaces/ws-1/models?limit=50&offset=0&folder_id=folder-1&sort=name"
    )

    const scope = screen.getByRole("button", { name: "模型范围" })
    for (const [name, visibility] of [
      ["工作空间共享", "workspace"],
      ["全部模型", null],
    ] as const) {
      fireEvent.pointerDown(scope)
      fireEvent.click(await screen.findByRole("menuitem", { name }))
      await screen.findByText("Charlie")
      expect(scope.textContent).toBe(name)
      const params = new URL(modelListUrls.at(-1)!, "http://localhost")
        .searchParams
      expect(params.get("visibility")).toBe(visibility)
      expect(params.get("folder_id")).toBe("folder-1")
      expect(params.get("sort")).toBe("name")
    }
  })

  test("toggles a model by clicking its card during bulk management", async () => {
    renderPage(<LlmPage />)

    const alphaHeading = await screen.findByText("Alpha")
    expect(alphaHeading.closest("[role='button']")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))

    const alphaCard = alphaHeading.closest<HTMLElement>("[role='button']")!
    const alphaCheckbox = screen.getByRole("checkbox", {
      name: "选择 Alpha",
    }) as HTMLInputElement
    fireEvent.click(alphaCard)

    expect(alphaCheckbox.checked).toBe(true)
    expect(screen.getByText("已选择 1 项")).toBeTruthy()

    fireEvent.click(alphaCheckbox)
    expect(alphaCheckbox.checked).toBe(false)
    expect(screen.getByText("已选择 0 项")).toBeTruthy()

    fireEvent.click(alphaCard)
    globalThis.fetch = (() =>
      new Promise<Response>(() => {})) as unknown as typeof fetch
    fireEvent.click(within(alphaCard).getByRole("button", { name: "编辑" }))
    expect(screen.getByRole("dialog", { name: "编辑模型" })).toBeTruthy()
    expect(alphaCheckbox.checked).toBe(true)
    expect(screen.getByText("已选择 1 项")).toBeTruthy()
  })

  test("keeps the model type and binding when switching to a compatible provider", async () => {
    const previousFetch = globalThis.fetch
    const speech = model({
      model_type: "STT",
      model_name: "recording",
      credential: { api_key: "****1111" },
    })
    const writes: unknown[] = []
    const forms: string[] = []
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([speech])
      if (url.pathname.endsWith("/model-providers")) {
        return jsonResponse([
          { provider: speech.provider, name: "Custom", model_types: ["LLM", "STT"] },
          { provider: "model_openai_provider", name: "OpenAI", model_types: ["LLM", "STT"] },
        ])
      }
      if (url.pathname.endsWith("/credential-form")) {
        forms.push(url.search)
        return jsonResponse([
          { field: "api_key", input_type: "PasswordInput", required: true },
        ])
      }
      if (url.pathname.endsWith("/models/model-alpha")) {
        const payload = JSON.parse(String(init?.body))
        writes.push({ method: init?.method, ...payload })
        return jsonResponse(model(payload))
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    await dialog.findByPlaceholderText("留空则保留当前凭据")
    expect(dialog.getByText("语音转文字")).toBeTruthy()
    expect(dialog.queryByLabelText("上下文长度")).toBeNull()
    fireEvent.pointerDown(dialog.getByLabelText("供应商"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenAI" }))
    const key = await dialog.findByLabelText("API Key")
    expect(forms.at(-1)).toBe("?provider=model_openai_provider&model_type=STT")
    expect(dialog.queryByPlaceholderText("留空则保留当前凭据")).toBeNull()
    fireEvent.change(key, { target: { value: "replacement-key" } })
    fireEvent.change(dialog.getByRole("textbox", { name: "基础模型" }), {
      target: { value: "whisper-1" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true))
    expect(writes).toEqual([
      expect.objectContaining({
        method: "PATCH",
        name: "Alpha",
        model_type: "STT",
        model_name: "whisper-1",
        provider: "model_openai_provider",
        credential: { api_key: "replacement-key" },
      }),
    ])
    expect(writes[0]).not.toHaveProperty("context_window_tokens")
  })

  test("reloads signed image credentials and clears previous keys when switching model types", async () => {
    const previousFetch = globalThis.fetch
    const provider = "model_xf_provider"
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/model-providers")) {
        return jsonResponse([{ provider, name: "Spark", model_types: ["LLM", "IMAGE"] }])
      }
      if (url.pathname.endsWith("/credential-form")) {
        const fields = url.searchParams.get("model_type") === "IMAGE"
          ? ["app_id", "api_key", "api_secret"]
          : ["api_key"]
        return jsonResponse(fields.map((field) => ({
          field, input_type: "PasswordInput", required: true,
        })))
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /Spark/ }))
    const dialog = within(await screen.findByRole("dialog"))
    fireEvent.change(await dialog.findByLabelText("API Key"), { target: { value: "chat-key" } })
    fireEvent.pointerDown(dialog.getByLabelText("模型类型"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "生图模型" }))
    expect((await dialog.findByLabelText("API Secret")).getAttribute("type")).toBe("password")
    expect((dialog.getByLabelText("API Key") as HTMLInputElement).value).toBe("")
    expect(dialog.getByLabelText("应用 ID").getAttribute("type")).toBe("password")
    fireEvent.pointerDown(dialog.getByLabelText("模型类型"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "大语言模型" }))
    await dialog.findByLabelText("API Key")
    expect(dialog.queryByLabelText("API Secret")).toBeNull()
  })

  test("lets a disabled speech model switch away from an unsupported provider", async () => {
    const previousFetch = globalThis.fetch
    const speech = model({
      model_type: "STT",
      status: "disabled",
      provider: "model_xf_provider",
    })
    const requests: string[] = []
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([speech])
      if (url.pathname.endsWith("/model-providers")) {
        return jsonResponse([
          { provider: speech.provider, name: "XF", model_types: ["LLM"] },
          { provider: "model_openai_provider", name: "OpenAI", model_types: ["LLM", "STT"] },
        ])
      }
      if (url.searchParams.has("provider")) {
        requests.push(url.search)
        if (url.pathname.endsWith("/credential-form")) {
          return jsonResponse([{ field: "api_key", input_type: "PasswordInput" }])
        }
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(requests).toEqual([])
    expect(dialog.getByText("此供应商不支持录音转写，请更换供应商。")).toBeTruthy()
    expect((dialog.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.pointerDown(dialog.getByLabelText("供应商"), { button: 0 })
    fireEvent.click(await screen.findByRole("menuitem", { name: "OpenAI" }))
    await dialog.findByLabelText("API Key")
    expect(dialog.getByText("语音转文字")).toBeTruthy()
    expect(requests).toHaveLength(2)
    expect(requests.every((url) => url.includes("provider=model_openai_provider"))).toBe(true)
  })

  test("lets a disabled speech model from an unsupported provider be renamed without whitespace-only false positives", async () => {
    const previousFetch = globalThis.fetch
    const speech = model({
      model_type: "STT",
      status: "disabled",
      provider: "model_xf_provider",
    })
    const notify = mock(() => undefined)
    session.notify = notify
    let submitted: unknown
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([speech])
      if (url.pathname.endsWith("/model-providers")) {
        return jsonResponse([
          { provider: speech.provider, name: "XF", model_types: ["LLM"] },
        ])
      }
      if (init?.method === "PATCH") {
        submitted = JSON.parse(String(init.body))
        return jsonResponse({ ...speech, ...(submitted as Partial<RegisteredModel>) })
      }
      return previousFetch(input, init)
    }) as typeof fetch

    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    const nameInput = dialog.getByLabelText("名称")
    const saveButton = dialog.getByRole("button", { name: "保存" }) as HTMLButtonElement

    expect(saveButton.disabled).toBe(true)

    fireEvent.change(nameInput, { target: { value: "Alpha " } })
    expect(saveButton.disabled).toBe(true)
    expect(dialog.queryByText("仅修改名称不会发起模型测试。")).toBeNull()

    fireEvent.change(nameInput, { target: { value: "   " } })
    expect(saveButton.disabled).toBe(true)

    fireEvent.change(nameInput, { target: { value: "  Legacy XF  " } })
    expect(saveButton.disabled).toBe(false)
    expect(dialog.getByText("仅修改名称不会发起模型测试。")).toBeTruthy()

    fireEvent.click(saveButton)
    await screen.findByText("Legacy XF")
    expect(submitted).toEqual({ name: "Legacy XF" })
    expect(notify).toHaveBeenCalledWith("success", "模型已重命名")
  })

  test("shows a failed connection test only inside the new model dialog", async () => {
    const notify = mock(() => undefined)
    session.notify = notify
    const previousFetch = globalThis.fetch
    globalThis.fetch = (async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/models")) {
        return jsonResponse(
          { detail: "Model test request failed: connection failed." },
          400
        )
      }
      return previousFetch(input, init)
    }) as typeof fetch

    renderPage(<LlmPage />)
    await screen.findByText("Alpha")
    fireEvent.click(screen.getByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /Custom/ }))
    const dialog = within(
      await screen.findByRole("dialog", { name: "接入模型" })
    )
    fireEvent.change(dialog.getByLabelText("名称"), {
      target: { value: "Test" },
    })
    fireEvent.change(dialog.getByRole("textbox", { name: "基础模型" }), {
      target: { value: "alpha-chat" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "接入模型" }))

    expect((await dialog.findByRole("alert")).textContent).toBe(
      "模型测试失败。无法连接模型服务，请检查 API URL 和网络。"
    )
    expect(notify).not.toHaveBeenCalled()
  })

  test("renames a speech model without resubmitting its connection or claiming a test", async () => {
    const previousFetch = globalThis.fetch
    const speech = model({
      model_type: "STT",
      model_name: "qwen-audio-3.0-asr-flash",
      credential: { api_base: "https://models.example.com/v1", api_key: "****1111" },
    })
    const notify = mock(() => undefined)
    session.notify = notify
    let submitted: unknown
    let finish!: (response: Response) => void
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([speech])
      if (url.pathname.endsWith("/credential-form"))
        return jsonResponse([
          { field: "api_base", input_type: "TextInput", required: true },
          { field: "api_key", input_type: "PasswordInput", required: true },
        ])
      if (init?.method === "PATCH") {
        submitted = JSON.parse(String(init.body))
        return new Promise<Response>((resolve) => { finish = resolve })
      }
      return previousFetch(input, init)
    }) as typeof fetch

    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    await dialog.findByPlaceholderText("留空则保留当前凭据")
    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "Dictation" } })
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    expect(submitted).toEqual({ name: "Dictation" })
    expect(dialog.getByRole("button", { name: "保存中" })).toBeTruthy()
    expect(dialog.queryByText(/正在测试模型连接|静音测试/)).toBeNull()
    finish(jsonResponse({ ...speech, name: "Dictation" }))
    await screen.findByText("Dictation")
    expect(notify).toHaveBeenCalledWith("success", "模型已重命名")
  })

  test("shows a failed STT test and lets the user correct the credentials", async () => {
    const previousFetch = globalThis.fetch
    const speech = model({ model_type: "STT", model_name: "speech" })
    const notify = mock(() => undefined)
    session.notify = notify
    let finish!: (response: Response) => void
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([speech])
      if (url.pathname.endsWith("/credential-form"))
        return jsonResponse([{ field: "api_key", input_type: "PasswordInput", required: true }])
      if (init?.method === "PATCH")
        return new Promise<Response>((resolve) => { finish = resolve })
      return previousFetch(input, init)
    }) as typeof fetch

    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    const key = (await dialog.findByLabelText("API Key")) as HTMLInputElement
    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "Dictation" } })
    fireEvent.change(key, { target: { value: "wrong" } })
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    expect(dialog.getByRole("status").textContent).toContain("正在测试模型连接")
    finish(jsonResponse({ detail: "Model test failed with provider status 401." }, 400))
    const alert = await dialog.findByRole("alert")
    expect(alert.textContent).toContain("401")
    expect(alert.textContent).toContain("凭据")
    expect(notify).not.toHaveBeenCalled()
    expect(key.value).toBe("wrong")
    fireEvent.change(key, { target: { value: "corrected" } })
    expect(dialog.queryByRole("alert")).toBeNull()
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    finish(jsonResponse(speech))
    await waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true))
    expect(notify).toHaveBeenCalledWith("success", "模型测试通过，模型已更新")
  })

  test("keeps the LLM context length separate from provider parameters and clears it on request", async () => {
    const previousFetch = globalThis.fetch
    const notify = mock(() => undefined)
    session.notify = notify
    const writes: Partial<RegisteredModel>[] = []
    let current = model({ id: "model-context" })
    globalThis.fetch = (async (input, init) => {
      if (
        String(input).includes("/models") &&
        (init?.method === "POST" || init?.method === "PATCH")
      ) {
        const payload = JSON.parse(String(init.body))
        writes.push(payload)
        current = { ...current, ...payload }
        return jsonResponse(current)
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    await screen.findByText("Alpha")
    fireEvent.click(screen.getByRole("button", { name: "接入模型" }))
    fireEvent.click(await screen.findByRole("button", { name: /Custom/ }))
    const create = within(await screen.findByRole("dialog"))
    fireEvent.change(create.getByLabelText("名称"), {
      target: { value: "Gamma" },
    })
    fireEvent.change(create.getByRole("textbox", { name: "基础模型" }), {
      target: { value: "gamma-chat" },
    })
    const params = { temperature: 0.5 }
    fireEvent.change(create.getByLabelText("额外请求参数"), {
      target: { value: JSON.stringify(params) },
    })
    const field = create.getByLabelText("上下文长度") as HTMLInputElement
    expect(field.value).toBe("")
    expect(field.placeholder).toBe("自动")
    for (const value of ["4095", "4096.5", "2000001"]) {
      fireEvent.change(field, { target: { value } })
      expect(field.checkValidity()).toBe(false)
    }
    for (const value of ["4096", "2000000", "65536"]) {
      fireEvent.change(field, { target: { value } })
      expect(field.checkValidity()).toBe(true)
    }
    fireEvent.click(create.getByRole("button", { name: "接入模型" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(writes[0]?.context_window_tokens).toBe(65536)
    expect(writes[0]?.request_params).toEqual(params)

    const card = screen
      .getByText("Gamma")
      .closest<HTMLElement>("[data-slot='resource-card']")!
    fireEvent.click(within(card).getByRole("button", { name: "编辑" }))
    const edit = within(await screen.findByRole("dialog"))
    const saved = edit.getByLabelText("上下文长度") as HTMLInputElement
    expect(saved.value).toBe("65536")
    fireEvent.change(edit.getByLabelText("名称"), {
      target: { value: "Delta" },
    })
    expect(edit.getByText("仅修改名称不会发起模型测试。")).toBeTruthy()
    fireEvent.change(saved, { target: { value: "" } })
    expect(edit.queryByText("仅修改名称不会发起模型测试。")).toBeNull()
    expect(edit.queryByText(/连接测试受系统超时限制/)).toBeNull()
    fireEvent.click(edit.getByRole("button", { name: "保存" }))
    await screen.findByText("Delta")
    expect(writes[1]).toEqual({ name: "Delta", context_window_tokens: null })
    expect(notify).toHaveBeenCalledWith("success", "模型设置已更新")

    fireEvent.click(within(card).getByRole("button", { name: "编辑" }))
    const reopened = within(await screen.findByRole("dialog"))
    const automatic = reopened.getByLabelText("上下文长度") as HTMLInputElement
    expect(automatic.value).toBe("")
    const requestParams = reopened.getByLabelText(
      "额外请求参数"
    ) as HTMLTextAreaElement
    expect(requestParams.value).toBe(JSON.stringify(params, null, 2))
    fireEvent.change(automatic, { target: { value: "8192" } })
    fireEvent.click(reopened.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(writes[2]).toEqual({ context_window_tokens: 8192 })

    fireEvent.click(within(card).getByRole("button", { name: "编辑" }))
    const fullEdit = within(await screen.findByRole("dialog"))
    fireEvent.change(fullEdit.getByLabelText("每分钟请求上限"), {
      target: { value: "30" },
    })
    fireEvent.click(fullEdit.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(writes[3]).toMatchObject({
      context_window_tokens: 8192,
      request_params: params,
      rate_limits: { rpm: 30, tpm: null },
    })
  })

  test("shows the detected context only for the original connection and never submits it", async () => {
    const previousFetch = globalThis.fetch
    const endpoint = "https://models.example.com/v1"
    const configured = model({
      credential: { api_base: endpoint },
      meta: { detected_context_window_tokens: 131072 },
    })
    let submitted: Partial<RegisteredModel> | undefined
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([configured])
      if (url.pathname.endsWith("/credential-form")) {
        return jsonResponse([
          { field: "api_base", input_type: "TextInput", required: true },
        ])
      }
      if (init?.method === "PATCH") {
        submitted = JSON.parse(String(init.body))
        return jsonResponse({ ...configured, ...submitted })
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    const api = await dialog.findByLabelText("API URL")
    const base = dialog.getByRole("textbox", { name: "基础模型" })
    const context = dialog.getByLabelText("上下文长度") as HTMLInputElement
    expect(context.value).toBe("")
    expect(context.placeholder).toBe("自动（131,072 Token）")
    expect(dialog.getByText(/Agent 默认使用 65,536 Token/)).toBeTruthy()
    fireEvent.change(api, { target: { value: "https://other.example.com/v1" } })
    expect(context.placeholder).toBe("自动")
    fireEvent.change(api, { target: { value: endpoint } })
    fireEvent.change(base, { target: { value: "other-chat" } })
    expect(context.placeholder).toBe("自动")
    fireEvent.change(base, { target: { value: configured.model_name } })
    fireEvent.change(context, { target: { value: "8192" } })
    expect(context.placeholder).toBe("自动")
    fireEvent.change(context, { target: { value: "" } })
    expect(context.placeholder).toBe("自动（131,072 Token）")
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(submitted?.context_window_tokens).toBeNull()
    expect(submitted?.request_params).toEqual({})
    expect(submitted).not.toHaveProperty("meta")
  })

  test("resets the context length when typing or selecting a different base model", async () => {
    const previousFetch = globalThis.fetch
    const configured = model({
      context_window_tokens: 8192,
      image_inputs: true,
      meta: { detected_context_window_tokens: -1 },
    })
    let submitted: Partial<RegisteredModel> | undefined
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "https://nexaflow.example")
      if (url.pathname.endsWith("/models")) return jsonResponse([configured])
      if (init?.method === "PATCH") {
        submitted = JSON.parse(String(init.body))
        return jsonResponse({ ...configured, ...submitted })
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = within(await screen.findByRole("dialog"))
    const base = dialog.getByRole("textbox", { name: "基础模型" })
    const context = dialog.getByLabelText("上下文长度") as HTMLInputElement
    const images = dialog.getByRole("button", { name: "图片输入" })
    fireEvent.change(base, { target: { value: "alpha-chat " } })
    expect(context.value).toBe("8192")
    expect(images.textContent).toBe("支持")
    fireEvent.change(base, { target: { value: "other-chat" } })
    expect(context.value).toBe("")
    expect(images.textContent).toBe("支持")

    fireEvent.change(context, { target: { value: "16384" } })
    fireEvent.pointerDown(dialog.getByRole("button", { name: "基础模型" }), {
      button: 0,
    })
    fireEvent.click(await screen.findByRole("menuitem", { name: "alpha-chat" }))
    expect(context.value).toBe("")
    expect(context.placeholder).toBe("自动")
    expect(images.textContent).toBe("支持")
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(submitted).toEqual({ context_window_tokens: null })
  })

  test("saves image input overrides and restores automatic detection", async () => {
    const previousFetch = globalThis.fetch
    const saved: (boolean | null)[] = []
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body))
        saved.push(payload.image_inputs)
        return Promise.resolve(jsonResponse(model(payload)))
      }
      return previousFetch(input, init)
    }) as typeof fetch
    renderPage(<LlmPage />)
    await screen.findByText("Alpha")
    for (const [current, next] of [
      ["自动", "支持"],
      ["支持", "不支持"],
      ["不支持", "自动"],
    ] as const) {
      const card = screen
        .getByText("Alpha")
        .closest<HTMLElement>("[data-slot='resource-card']")!
      fireEvent.click(within(card).getByRole("button", { name: "编辑" }))
      const dialog = within(await screen.findByRole("dialog"))
      const trigger = dialog.getByRole("button", { name: "图片输入" })
      expect(trigger.textContent).toBe(current)
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
      fireEvent.click(await screen.findByRole("menuitem", { name: next }))
      fireEvent.click(dialog.getByRole("button", { name: "保存" }))
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true)
      )
    }
    expect(saved).toEqual([true, false, null])
  })

  test("explains the bounded connection test and locks the dialog while saving", async () => {
    renderPage(<LlmPage />)

    const alphaHeading = await screen.findByText("Alpha")
    const alphaCard = alphaHeading.closest<HTMLElement>(
      "[data-slot='resource-card']"
    )!
    fireEvent.click(within(alphaCard).getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog", { name: "编辑模型" })
    expect(
      within(dialog).getByText(
        "连接测试受系统超时限制；只有测试通过后才会保存模型。"
      )
    ).toBeTruthy()

    let resolveSave!: (response: Response) => void
    let submitted: unknown
    const previousFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        submitted = JSON.parse(String(init.body))
        return new Promise<Response>((resolve) => {
          resolveSave = resolve
        })
      }
      return previousFetch(input, init)
    }) as typeof fetch

    fireEvent.change(within(dialog).getByLabelText("每分钟请求上限"), { target: { value: "20" } })
    fireEvent.change(within(dialog).getByLabelText("每分钟 Token 上限"), { target: { value: "10000" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))

    expect((await within(dialog).findByRole("status")).textContent).toContain(
      "正在测试模型连接"
    )
    expect(submitted).toMatchObject({ rate_limits: { rpm: 20, tpm: 10000 } })
    expect(
      (
        within(dialog).getByRole("button", {
          name: "取消",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
    const save = within(dialog).getByRole("button", {
      name: "测试并保存中...",
    }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(save.getAttribute("aria-busy")).toBe("true")
    expect(save.querySelector("svg.animate-spin")).toBeTruthy()

    resolveSave(jsonResponse(model({})))
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true)
    )
  })
})
