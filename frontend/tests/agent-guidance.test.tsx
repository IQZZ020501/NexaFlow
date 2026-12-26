/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import { useState } from "react"
import { act } from "@testing-library/react"

import {
  AgentConversationStarters,
  AgentConversationWelcome,
} from "@/components/agents/agent-conversation-starters"
import { AgentGuidanceFields } from "@/components/agents/agent-guidance"
import { LanguageProvider } from "@/contexts/language-provider"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import {
  cleanup,
  fireEvent,
  makeSession,
  mockNextImage,
  mockUseSession,
  render,
  renderPage,
  screen,
} from "./helpers/dom"

const notify = mock(() => undefined)
mockNextImage()
mockUseSession(makeSession({ notify }))
afterEach(cleanup)

type Task = { title: string; prompt: string }

function Editor({
  disabled,
  onGenerate,
  onSelect,
}: {
  onSelect?: (prompt: string) => void
  disabled?: boolean
  onGenerate?: () => Promise<Task[]>
}) {
  const [value, setValue] = useState(defaultInteractionConfig)
  return (
    <>
      <AgentGuidanceFields
        value={value}
        onChange={setValue}
        onGenerate={onGenerate}
        disabled={disabled}
      />
      <AgentConversationStarters
        value={value}
        disabled={false}
        onSelect={onSelect ?? (() => undefined)}
      />
    </>
  )
}

function button(name: string | RegExp) {
  return screen.getByRole("button", { name }) as HTMLButtonElement
}

test("rotates distinct default greetings every 20–40 seconds until unmount", () => {
  const schedule = window.setTimeout
  const cancel = window.clearTimeout
  const timers = new Map<number, { delay: number; run: () => void }>()
  let nextId = 0
  window.setTimeout = ((...args: Parameters<typeof window.setTimeout>) => {
    const [run, delay = 0] = args
    if (delay < 1000 || typeof run !== "function") return schedule(...args)
    timers.set(--nextId, { delay, run: () => run() })
    return nextId
  }) as typeof window.setTimeout
  window.clearTimeout = ((id?: number) => {
    if (typeof id !== "number" || !timers.delete(id)) cancel(id)
  }) as typeof window.clearTimeout
  try {
    const view = render(<AgentConversationWelcome />, {
      wrapper: LanguageProvider,
    })
    const greeting = () => screen.getByRole("heading", { level: 2 }).textContent
    for (let i = 0; i < 4; i++) {
      const before = greeting()
      expect(before).toBeTruthy()
      expect(timers.size).toBe(1)
      const [[id, timer]] = timers
      expect(timer.delay).toBeGreaterThanOrEqual(20_000)
      expect(timer.delay).toBeLessThanOrEqual(40_000)
      timers.delete(id)
      act(timer.run)
      expect(greeting()).not.toBe(before)
    }
    view.unmount()
    expect(timers.size).toBe(0)
  } finally {
    window.setTimeout = schedule
    window.clearTimeout = cancel
  }
})

test("fades only the scrollable edges of the starter row as it scrolls and resizes", () => {
  const original = globalThis.ResizeObserver
  let resize!: () => void
  const observed = new Set<Element>()
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resize = () => callback([], this)
    }
    observe(target: Element) {
      observed.add(target)
    }
    unobserve(target: Element) {
      observed.delete(target)
    }
    disconnect() {
      observed.clear()
    }
  }
  try {
    const tasks = ["A", "B", "C", "D"].map((title) => ({
      title,
      prompt: title,
    }))
    const view = renderPage(
      <AgentConversationStarters
        value={{ ...defaultInteractionConfig(), quick_tasks: tasks }}
        disabled={false}
        onSelect={() => undefined}
      />
    )
    const row = screen.getByRole("group", { name: "对话引导" })
    const edges = () => [
      row.hasAttribute("data-fade-left"),
      row.hasAttribute("data-fade-right"),
    ]
    let width = 502
    Object.defineProperties(row, {
      clientWidth: { get: () => width },
      scrollWidth: { value: 620 },
    })
    expect(observed.has(row)).toBe(true)
    expect(observed.has(button("D"))).toBe(true)
    act(resize)
    expect(edges()).toEqual([false, true])
    row.scrollLeft = 64
    fireEvent.scroll(row)
    expect(edges()).toEqual([true, true])
    row.scrollLeft = 117.75
    fireEvent.scroll(row)
    expect(edges()).toEqual([true, false])
    width = 620
    row.scrollLeft = 0
    act(resize)
    expect(edges()).toEqual([false, false])
    view.unmount()
    expect(observed.size).toBe(0)
  } finally {
    globalThis.ResizeObserver = original
  }
})

test("offers only starter questions in guidance and keeps voice controls independent", () => {
  renderPage(<Editor />)
  fireEvent.click(button(/对话引导/))
  expect(screen.queryByRole("textbox")).toBeNull()
  fireEvent.click(button("添加问题"))
  expect(screen.queryByText("快捷任务")).toBeNull()
  expect(screen.queryByText("开场白")).toBeNull()
  fireEvent.change(screen.getByLabelText("引导问题"), {
    target: { value: "Request time off" },
  })
  expect(button("Request time off")).toBeTruthy()
  fireEvent.click(screen.getByText("自定义按钮文字"))
  fireEvent.change(screen.getByLabelText("按钮文字"), {
    target: { value: "Vacation" },
  })
  expect(button("Vacation")).toBeTruthy()
  fireEvent.click(button(/语音交互/))
  expect(button("语音模型").disabled).toBe(true)
  expect(screen.getByText("请先在模型管理中添加语音转文字模型。")).toBeTruthy()
  expect(screen.queryByText("文字转语音")).toBeNull()
  fireEvent.click(button("删除问题"))
  expect(screen.queryByRole("button", { name: "Vacation" })).toBeNull()
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(button(/对话引导/).textContent).toContain("未配置")
})

test("shortens long labels without losing the prompt and edits only one question at a time", () => {
  const select = mock((_prompt: string) => undefined)
  renderPage(<Editor onSelect={select} />)
  fireEvent.click(button(/对话引导/))
  const prompt = "A".repeat(30) + "😊 and more"
  const title = "A".repeat(30) + "😊…"
  fireEvent.click(button("添加问题"))
  fireEvent.change(screen.getByLabelText("引导问题"), {
    target: { value: prompt },
  })
  fireEvent.click(button(title))
  expect(select).toHaveBeenCalledWith(prompt)
  fireEvent.click(button("添加问题"))
  fireEvent.change(screen.getByLabelText("引导问题"), {
    target: { value: "Second" },
  })
  expect(screen.queryByDisplayValue(prompt)).toBeNull()
  fireEvent.click(button("编辑问题「" + title + "」"))
  expect(screen.getByDisplayValue(prompt)).toBeTruthy()
  fireEvent.click(button("删除问题"))
  expect(button("Second")).toBeTruthy()
  expect(screen.queryByRole("button", { name: title })).toBeNull()
})

test("appends generated tasks without overwriting edits, duplicates or exceeding the limit", async () => {
  const result = Promise.withResolvers<Task[]>()
  renderPage(<Editor onGenerate={() => result.promise} />)
  fireEvent.click(button(/对话引导/))
  fireEvent.click(button("AI 生成问题"))
  expect(button("正在生成问题").disabled).toBe(true)
  fireEvent.click(button("添加问题"))
  fireEvent.change(screen.getByLabelText("引导问题"), {
    target: { value: "A" },
  })
  await act(async () => {
    result.resolve(
      ["A", "B", "C", "D", "E"].map((title) => ({ title, prompt: "AI" }))
    )
  })
  expect(screen.getByDisplayValue("A")).toBeTruthy()
  for (const title of ["B", "C", "D"]) expect(button(title)).toBeTruthy()
  expect(screen.queryByRole("button", { name: "E" })).toBeNull()
  fireEvent.click(button("编辑问题「B」"))
  expect(screen.getByDisplayValue("AI")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("引导问题"), {
    target: { value: "Updated" },
  })
  expect(button("B")).toBeTruthy()
  expect(screen.getByDisplayValue("Updated")).toBeTruthy()
  expect(button("添加问题").disabled).toBe(true)
  expect(button("AI 生成问题").disabled).toBe(true)
})

test("read-only settings prevent changes and generation", () => {
  renderPage(<Editor disabled onGenerate={async () => []} />)
  fireEvent.click(button(/对话引导/))
  fireEvent.click(button(/语音交互/))
  expect(button("添加问题").disabled).toBe(true)
  expect(button("AI 生成问题").disabled).toBe(true)
  expect(screen.queryByLabelText("欢迎语")).toBeNull()
  expect(button("语音模型").disabled).toBe(true)
})

test("binds an active speech model for transcription after recording", async () => {
  const change = mock(() => undefined)
  const common = {
    visibility: "workspace" as const,
    status: "active",
    model_name: "whisper-1",
  }
  renderPage(
    <AgentGuidanceFields
      value={defaultInteractionConfig()}
      onChange={change}
      models={[
        { ...common, id: "one", name: "One", model_type: "STT" },
        {
          ...common,
          id: "off",
          name: "Disabled",
          model_type: "STT",
          status: "disabled",
        },
        { ...common, id: "chat", name: "Other", model_type: "LLM" },
      ]}
    />
  )
  fireEvent.click(button(/语音交互/))
  expect(button("语音模型").textContent).toBe("未开启")
  fireEvent.pointerDown(button("语音模型"))
  const option = await screen.findByRole("menuitem", {
    name: /One.*工作空间共享/,
  })
  expect(screen.queryByText(/Disabled|Other/)).toBeNull()
  fireEvent.click(option)
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      stt_model_id: "one",
      stt_type: "RECORDING",
      tts_type: "NONE",
    })
  )
})

test("summarizes the speech model when collapsed and distinguishes scopes when expanded", async () => {
  const name = "qwen-audio-3.0-asr-flash"
  const model = { model_name: name, name, status: "active", model_type: "STT" }
  const change = mock(() => undefined)
  renderPage(
    <AgentGuidanceFields
      value={{
        ...defaultInteractionConfig(),
        stt_type: "RECORDING",
        stt_model_id: "mine",
      }}
      onChange={change}
      models={[
        { ...model, id: "mine", visibility: "personal" },
        { ...model, id: "shared", visibility: "workspace" },
      ]}
    />
  )
  const section = button(/语音交互/)
  expect(section.getAttribute("aria-expanded")).toBe("false")
  expect(section.textContent).toContain(name)
  expect(screen.queryByRole("button", { name: "语音模型" })).toBeNull()
  fireEvent.click(section)
  expect(section.getAttribute("aria-expanded")).toBe("true")
  expect(screen.getByText("语音转文字")).toBeTruthy()
  const trigger = button("语音模型")
  expect(trigger.title).toBe(name)
  expect(
    screen.getByText("发布到工作空间前，请改用共享语音模型。")
  ).toBeTruthy()
  fireEvent.keyDown(trigger, { key: "ArrowDown" })
  const mine = await screen.findByRole("menuitem", { name: /qwen.*仅自己/ })
  expect(mine.getAttribute("aria-current")).toBe("true")
  fireEvent.click(screen.getByRole("menuitem", { name: /qwen.*工作空间共享/ }))
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ stt_model_id: "shared", stt_type: "RECORDING" })
  )
  fireEvent.click(section)
  expect(screen.queryByRole("button", { name: "语音模型" })).toBeNull()
  expect(change).toHaveBeenCalledTimes(1)
})

test("lets the user clear an unavailable speech model", async () => {
  const change = mock(() => undefined)
  renderPage(
    <AgentGuidanceFields
      value={{
        ...defaultInteractionConfig(),
        stt_type: "RECORDING",
        stt_model_id: "gone",
      }}
      onChange={change}
    />
  )
  fireEvent.click(button(/语音交互/))
  expect(button("语音模型").textContent).toBe("语音模型不可用")
  expect(screen.getByText("语音模型不可用，请检查配置或权限。")).toBeTruthy()
  fireEvent.pointerDown(button("语音模型"))
  fireEvent.click(await screen.findByRole("menuitem", { name: "未开启" }))
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ stt_model_id: undefined, stt_type: "NONE" })
  )
})
