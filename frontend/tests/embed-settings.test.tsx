/* @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { AgentOverviewPanel } from "@/components/agents/agent-management-panels"
import { useLanguage } from "@/contexts/language-provider"
import type { EmbedSettings } from "@/lib/api/embed-settings"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const disabled: EmbedSettings = {
  enabled: false,
  allowed_origins: [],
  access_mode: "login",
  allow_uploads: false,
  show_history: false,
}

const active: EmbedSettings = {
  ...disabled,
  enabled: true,
  allowed_origins: ["https://docs.example"],
}

const notify = mock(() => undefined)
const writeText = mock(async (text: string) => text)

function Panel({
  manager = true,
  published = true,
  changed = false,
  kind = "agent",
  prologue = "",
}: {
  manager?: boolean
  published?: boolean
  changed?: boolean
  kind?: "agent" | "workflow"
  prologue?: string
}) {
  const { t } = useLanguage()
  return (
    <AgentOverviewPanel
      agent={{
        id: "app-1",
        workspace_id: "ws-1",
        app_type: kind,
        name: 'My "assistant" & <test>',
        description: "",
        interaction_config: { ...defaultInteractionConfig(), prologue },
        instructions: "",
        model_id: "model-1",
        knowledge_base_ids: [],
        status: "active",
        published,
        has_unpublished_changes: changed,
        published_by_user_id: null,
        published_at: null,
        created_by_user_id: "user-1",
        can_edit: true,
        created_at: "",
        updated_at: "",
      }}
      token="owner-token"
      workspaceId="ws-1"
      canViewCredentials
      canManageCredentials={manager}
      t={t}
      notify={notify}
    />
  )
}

beforeEach(() => {
  const testWindow = window as unknown as {
    happyDOM: { setURL: (url: string) => void }
  }
  testWindow.happyDOM.setURL("https://app.example/app")
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  })
  notify.mockClear()
  writeText.mockClear()
})

afterEach(() => {
  cleanup()
  resetFetch()
})

function button(name: string) {
  return screen.getByRole("button", { name }) as HTMLButtonElement
}

test("only managers may open embed settings", async () => {
  renderPage(<Panel manager={false} />)
  await screen.findByText("嵌入网站")
  expect(button("获取嵌入代码").disabled).toBe(true)
  expect(screen.queryByRole("dialog")).toBeNull()
})

test.each(["agent", "workflow"] as const)(
  "respects workflow-only greetings in the %s embed preview",
  async (kind) => {
    withFetch(() => jsonResponse(active))
    renderPage(<Panel kind={kind} prologue="Legacy greeting" />)
    fireEvent.click(button("获取嵌入代码"))
    const preview = await screen.findByRole("tabpanel")
    expect(preview.textContent).toContain(
      kind === "workflow" ? "Legacy greeting" : "你好！有什么可以帮你？"
    )
  }
)

test("validates and saves server access separately from the local iframe and script previews", async () => {
  const requests: string[] = []
  const sent: EmbedSettings[] = []
  withFetch((url, init) => {
    requests.push(url)
    if (init?.method === "PUT") {
      sent.push(JSON.parse(String(init.body)))
      return jsonResponse(sent.at(-1))
    }
    return jsonResponse(disabled)
  })
  renderPage(<Panel kind="workflow" />)
  expect(requests).toHaveLength(0)
  fireEvent.click(button("获取嵌入代码"))
  const enable = await screen.findByRole("switch", { name: "启用嵌入" })
  expect(button("复制代码").disabled).toBe(true)
  fireEvent.click(enable)
  expect(screen.getByRole("alert").textContent).toContain("请添加网站")
  const origins = screen.getByLabelText("允许嵌入的网站")
  for (const value of [
    "http://example.com",
    "https://example.com/path",
    "https://*.example.com",
    "https://example..com",
    "http://127.1",
    "https://example.com:0",
    "https://example.com:99999",
    "https://example.com\n".repeat(21),
  ]) {
    fireEvent.change(origins, { target: { value } })
    expect(button("保存配置").disabled).toBe(true)
  }
  fireEvent.change(origins, {
    target: { value: "https://docs.example\n\n http://localhost:8001 " },
  })
  fireEvent.click(button("匿名访问"))
  expect(screen.getByText(/消耗发布者的资源/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText("允许文件上传"))
  fireEvent.click(screen.getByLabelText("显示历史对话"))
  expect(screen.getByText(/文件上传还需在应用中开启/)).toBeTruthy()
  fireEvent.click(button("保存配置"))
  await waitFor(() => expect(button("复制代码").disabled).toBe(false))
  expect(sent[0]).toEqual({
    ...active,
    access_mode: "anonymous",
    allow_uploads: true,
    show_history: true,
    allowed_origins: ["https://docs.example", "http://localhost:8001"],
  })
  expect(notify).toHaveBeenCalledWith("success", "嵌入设置已保存")
  fireEvent.click(button("复制代码"))
  const iframe = writeText.mock.calls[0]![0]
  expect(iframe).toContain("<iframe")
  expect(iframe).toContain(
    'title="My &quot;assistant&quot; &amp; &lt;test&gt;"'
  )
  expect(iframe).toContain(
    "https://app.example/embed/app-1?theme=auto&amp;color=%232563eb"
  )
  expect(iframe).toContain('referrerpolicy="origin"')
  expect(iframe).not.toContain("owner-token")
  const preview = screen.getByRole("tab", { name: "实时预览" })
  const code = screen.getByRole("tab", { name: "嵌入代码" })
  expect(preview.getAttribute("aria-selected")).toBe("true")
  fireEvent.mouseDown(code, { button: 0 })
  expect(screen.getByRole("tabpanel").textContent).toBe(iframe)
  fireEvent.click(button("悬浮窗口"))
  fireEvent.click(button("深色"))
  fireEvent.click(button("左下角"))
  fireEvent.change(screen.getByLabelText("主题色"), {
    target: { value: "#154e94" },
  })
  fireEvent.change(screen.getByLabelText("宽度（像素）"), {
    target: { value: "460" },
  })
  fireEvent.change(screen.getByLabelText("高度（像素）"), {
    target: { value: "720" },
  })
  expect(button("保存配置").disabled).toBe(true)
  fireEvent.click(button("复制代码"))
  const script = writeText.mock.calls[1]![0]
  expect(script).toContain("<script")
  expect(script).toContain('src="https://app.example/embed.js"')
  expect(script).toContain(
    'data-title="My &quot;assistant&quot; &amp; &lt;test&gt;"'
  )
  expect(script).toContain('data-agent-id="app-1"')
  expect(script).toContain('data-theme="dark"')
  expect(script).toContain('data-position="bottom-left"')
  expect(script).toContain('data-width="460"')
  expect(script).toContain('data-height="720"')
  expect(script).toContain('data-color="#154e94"')
  expect(script).not.toContain("owner-token")
  expect(screen.getByRole("tabpanel").textContent).toBe(script)
  fireEvent.mouseDown(preview, { button: 0 })
  expect(preview.getAttribute("aria-selected")).toBe("true")
  const path = "/api/v1/workspaces/ws-1/agents/app-1/embed-settings"
  expect(requests).toEqual([path, path])
  fireEvent.click(screen.getByText("关闭"))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("restores saved settings after a load retry and keeps unsaved edits on failure", async () => {
  withFetch(() => jsonResponse({ detail: "Forbidden" }, 403))
  renderPage(<Panel />)
  fireEvent.click(button("获取嵌入代码"))
  const retry = await screen.findByText("重试")
  withFetch((_url, init) =>
    init?.method === "PUT"
      ? jsonResponse({ detail: "Forbidden" }, 403)
      : jsonResponse(active)
  )
  fireEvent.click(retry)
  await screen.findByRole("switch")
  expect(button("复制代码").disabled).toBe(false)
  fireEvent.click(button("匿名访问"))
  expect(button("复制代码").disabled).toBe(true)
  fireEvent.click(button("保存配置"))
  await waitFor(() =>
    expect(notify).toHaveBeenCalledWith("error", "资源不存在或无权访问")
  )
  expect(button("匿名访问").getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(button("登录访问"))
  expect(button("复制代码").disabled).toBe(false)
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("Agent snippets follow the publication and never freeze a local accent", async () => {
  withFetch(() => jsonResponse(active))
  renderPage(<Panel />)
  fireEvent.click(button("获取嵌入代码"))
  await screen.findByRole("switch")
  expect(screen.queryByLabelText("主题色")).toBeNull()
  fireEvent.mouseDown(screen.getByRole("tab", { name: "嵌入代码" }), {
    button: 0,
  })
  const iframe = screen.getByRole("tabpanel").textContent
  expect(iframe).toContain("/embed/app-1?theme=auto")
  expect(iframe).not.toContain("color=")
  fireEvent.click(button("悬浮窗口"))
  const script = screen.getByRole("tabpanel").textContent
  expect(script).toContain('data-appearance="agent"')
  expect(script).not.toContain("data-color")
})

test("previews and copies the published Agent when the draft has changed", async () => {
  const avatar = "data:image/webp;base64,AAAA"
  withFetch((url) =>
    jsonResponse(
      url.endsWith("/profile")
        ? {
            id: "app-1",
            name: "Published assistant",
            avatar_data: avatar,
            interaction_config: {
              ...defaultInteractionConfig(),
              appearance: { welcome_message: "Published greeting" },
            },
          }
        : { ...active, allow_uploads: true }
    )
  )
  renderPage(<Panel changed />)
  fireEvent.click(button("获取嵌入代码"))
  await screen.findByText("Published greeting")
  expect(
    screen.getByRole("tabpanel").querySelector(`img[src="${avatar}"]`)
  ).toBeTruthy()
  fireEvent.click(button("复制代码"))
  expect(writeText.mock.calls[0]![0]).toContain('title="Published assistant"')
})

test("an unavailable publication never exposes the draft in the preview or snippet", async () => {
  const profile = Promise.withResolvers<Response>()
  withFetch((url) =>
    url.endsWith("/profile") ? profile.promise : jsonResponse(active)
  )
  renderPage(<Panel changed />)
  fireEvent.click(button("获取嵌入代码"))
  await screen.findByRole("switch")
  expect(button("复制代码").disabled).toBe(true)
  profile.resolve(jsonResponse({ detail: "Published agent not found." }, 404))
  await screen.findByText("暂时无法预览已发布的外观。")
  expect(screen.getByRole("tabpanel").textContent).not.toContain("My")
  fireEvent.click(button("复制代码"))
  expect(writeText.mock.calls[0]![0]).toContain('title="智能体"')
})

test("explains the publication requirement before copying", async () => {
  withFetch(() => jsonResponse(active))
  renderPage(<Panel published={false} />)
  fireEvent.click(button("获取嵌入代码"))
  await screen.findByText("发布后可复制嵌入代码。")
  expect(button("复制代码").disabled).toBe(true)
})
