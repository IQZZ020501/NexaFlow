/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import { useState } from "react"

import { AgentAppearanceFields } from "@/components/agents/agent-appearance-fields"
import { AgentAppearanceContext } from "@/components/agents/agent-chat-icon"
import { AgentConversationWelcome } from "@/components/agents/agent-conversation-starters"
import type { AgentFormState } from "@/components/agents/agents-page"
import { useLanguage } from "@/contexts/language-provider"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextImage,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const notify = mock(() => undefined)
mockNextImage()
mockUseSession(makeSession({ notify }))
afterEach(() => {
  cleanup()
  resetFetch()
  notify.mockClear()
})

function Editor({ readOnly = false }) {
  const { t } = useLanguage()
  const [form, setForm] = useState<AgentFormState>({
    id: "agent-1",
    appType: "agent",
    name: "Assistant",
    description: "",
    modelId: "model",
    imageModelId: "",
    instructions: "",
    knowledgeBaseIds: [],
    tools: [],
    status: "active",
    interactionConfig: {
      ...defaultInteractionConfig(),
      quick_tasks: [{ title: "Hi", prompt: "Hi" }],
    },
  })
  const appearance = form.interactionConfig.appearance
  const avatar = appearance?.avatar_key
    ? form.avatarPreview?.avatar_data
    : undefined
  return (
    <>
      <AgentAppearanceFields
        form={form}
        setForm={setForm}
        t={t}
        readOnly={readOnly}
        token="token"
        workspaceId="ws"
      />
      <div data-testid="preview">
        <AgentAppearanceContext value={{ appearance, avatar }}>
          <AgentConversationWelcome compact />
        </AgentAppearanceContext>
      </div>
      <output>{JSON.stringify(form.interactionConfig)}</output>
    </>
  )
}

function setup(readOnly = false) {
  const { container } = renderPage(<Editor readOnly={readOnly} />)
  fireEvent.click(screen.getByRole("button", { name: /外观设置/ }))
  return {
    config: () => JSON.parse(container.querySelector("output")!.textContent!),
    bot: () =>
      screen
        .getByTestId("preview")
        .querySelector('[data-slot="nexaflow-bot-avatar"]'),
    image: () =>
      screen.getByTestId("preview").querySelector("img")?.getAttribute("src"),
    choose: (file: File) =>
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [file] },
      }),
  }
}

test("edits only the Agent appearance, previews a plain greeting, and restores defaults", () => {
  const { config, bot, image } = setup()
  expect(bot()).toBeTruthy()
  const message = "Hello\n<b>world</b>"
  fireEvent.change(screen.getByLabelText("欢迎语"), {
    target: { value: message },
  })
  fireEvent.click(screen.getByRole("switch"))
  fireEvent.click(screen.getByRole("button", { name: "主题色 #7c3aed" }))
  expect(screen.getByRole("heading").textContent).toBe(message)
  expect(screen.getByRole("heading").querySelector("b")).toBeNull()
  expect(bot()).toBeNull()
  expect(image()).toBeUndefined()
  expect(config().appearance).toEqual({
    welcome_message: message,
    hide_branding: true,
    primary_color: "#7c3aed",
  })
  fireEvent.change(screen.getByLabelText("自定义主题色"), {
    target: { value: "#882222" },
  })
  expect(config().appearance.primary_color).toBe("#882222")
  fireEvent.click(screen.getByRole("button", { name: "跟随主题" }))
  expect(config().appearance.primary_color).toBeUndefined()
  fireEvent.click(screen.getByRole("button", { name: "恢复默认外观" }))
  expect(config().appearance).toBeUndefined()
  expect(config().quick_tasks[0].title).toBe("Hi")
  expect(bot()).toBeTruthy()
})

test("sends the image as multipart and keeps only the scoped key in the draft", async () => {
  const { config, bot, image, choose } = setup()
  const avatar = {
    avatar_key: "image-id",
    avatar_data: "data:image/webp;base64,AAAA",
  }
  withFetch((url, init) => {
    expect(url).toEndWith("/workspaces/ws/agents/agent-1/avatar")
    expect(init?.method).toBe("POST")
    expect(init?.body).toBeInstanceOf(FormData)
    return jsonResponse(avatar, 201)
  })
  fireEvent.click(screen.getByRole("switch"))
  choose(new File(["image"], "test.jpg"))
  await screen.findByRole("button", { name: "更换头像" })
  expect(image()).toBe(avatar.avatar_data)
  expect(bot()).toBeNull()
  expect(config().appearance).toEqual({
    avatar_key: "image-id",
    hide_branding: true,
  })
  withFetch(() => jsonResponse({ detail: "Invalid Agent avatar." }, 422))
  choose(new File(["not an image"], "bad.jpg"))
  await waitFor(() =>
    expect(notify).toHaveBeenCalledWith("error", expect.stringContaining("PNG"))
  )
  expect(image()).toBe(avatar.avatar_data)
  choose(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "too-big.jpg"))
  expect(notify).toHaveBeenCalledWith("error", "头像大小不能超过 2 MiB。")
  fireEvent.click(screen.getByRole("button", { name: "移除" }))
  expect(config().appearance.avatar_key).toBeUndefined()
  expect(image()).toBeUndefined()
})

test("read-only settings do not enable edits", () => {
  setup(true)
  expect(
    screen.getByLabelText("欢迎语").closest("fieldset")?.disabled
  ).toBeTrue()
})
