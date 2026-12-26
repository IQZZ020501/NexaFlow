/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { AgentSpeechInput } from "@/components/agents/agent-speech-input"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  renderPage,
  resetFetch,
  screen,
  withFetch,
} from "./helpers/dom"

afterEach(() => {
  cleanup()
  resetFetch()
  for (const key of ["isSecureContext", "AudioContext", "AudioWorkletNode"]) {
    Reflect.deleteProperty(window, key)
  }
  Reflect.deleteProperty(navigator, "mediaDevices")
})

function renderSpeechInput(
  getUserMedia = async () => ({ getTracks: () => [] }),
  onError: (message: string) => void = () => {}
) {
  const drafts: string[] = []
  const port = {
    onmessage: null as ((event: { data: ArrayBuffer | "end" }) => void) | null,
    postMessage() {},
  }
  Object.assign(window, {
    isSecureContext: true,
    AudioContext: class {
      sampleRate = 48000
      audioWorklet = { addModule: async () => {} }
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect() {} }
      }
    },
    AudioWorkletNode: class {
      port = port
      connect() {}
      disconnect() {}
    },
  })
  Object.assign(navigator, { mediaDevices: { getUserMedia } })
  renderPage(
    <AgentSpeechInput
      target={{
        agentId: "agent",
        conversation: "chat",
        token: "test",
      }}
      value="Draft"
      onChange={(text) => drafts.push(text)}
      onError={onError}
      disabled={false}
    />
  )
  return { port, drafts }
}

async function startRecording() {
  const { port, drafts } = renderSpeechInput()
  fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
  const stop = await screen.findByRole("button", { name: "停止语音输入" })
  return { stop, port, drafts }
}

test("denied microphone access shows instructions until dismissed and allows retry", async () => {
  const errors: string[] = []
  let allowed = false
  renderSpeechInput(
    async () => {
      if (!allowed) throw new DOMException("denied", "NotAllowedError")
      return { getTracks: () => [] }
    },
    (message) => errors.push(message)
  )
  const mic = screen.getByRole("button", { name: "开始语音输入" })
  fireEvent.click(mic)
  const help = await screen.findByRole("dialog", { name: "如何开启麦克风权限" })
  expect(help.querySelectorAll("li")).toHaveLength(3)
  expect(help.textContent).toContain("地址栏")
  expect(help.textContent).toContain("「麦克风」设为「允许」")
  expect(help.textContent).toContain("刷新")
  fireEvent.click(screen.getByText("查看 Safari 和系统权限设置"))
  expect(help.querySelector("details")?.open).toBe(true)
  expect(help.textContent).toContain("隐私与安全性")
  expect(help.textContent).toContain("Windows 11")
  expect(errors).toEqual([])

  fireEvent.click(screen.getByRole("button", { name: "关闭提示" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  allowed = true
  fireEvent.click(mic)
  expect(
    await screen.findByRole("button", { name: "停止语音输入" })
  ).toBeTruthy()
})

test("a missing microphone still reports a device error", async () => {
  const errors: string[] = []
  renderSpeechInput(
    async () => {
      throw new DOMException("missing", "NotFoundError")
    },
    (message) => errors.push(message)
  )
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
  })
  expect(errors).toEqual(["无法使用麦克风，请检查设备是否连接或被占用。"])
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("the listening wave follows microphone levels and disappears on stop", async () => {
  const { stop, port } = await startRecording()
  const wave = stop.querySelector<HTMLElement>(".bui-speech-wave")
  expect(wave?.getAttribute("aria-hidden")).toBe("true")
  expect(stop.textContent).toBe("停止")

  const level = () => Number(wave?.style.getPropertyValue("--speech-level"))
  port.onmessage?.({ data: new Int16Array(1920).buffer })
  expect(level()).toBe(0)
  port.onmessage?.({ data: new Int16Array(1920).fill(-2048).buffer })
  expect(level()).toBeGreaterThan(0)

  fireEvent.click(stop)
  expect(screen.getByRole("button", { name: "正在完成转写" })).toBeTruthy()
  expect(wave?.isConnected).toBe(false)
})

test("uploads the complete recording once on stop and appends only the final text", async () => {
  const requests: { url: string; init: RequestInit }[] = []
  withFetch((url, init = {}) => {
    requests.push({ url, init })
    return jsonResponse({ text: " words " })
  })
  const { stop, port, drafts } = await startRecording()
  port.onmessage?.({ data: new Int16Array(1920).buffer })
  expect(requests).toHaveLength(0)
  expect(drafts).toEqual([])
  fireEvent.click(stop)
  expect(requests).toHaveLength(0)
  await act(async () => {
    port.onmessage?.({ data: new Int16Array(100).buffer })
    port.onmessage?.({ data: "end" })
  })
  expect(requests).toHaveLength(1)
  const { url, init } = requests[0]
  expect(url).toEndWith("/api/v1/public/agents/agent/speech")
  expect(init.method).toBe("POST")
  expect(new Headers(init.headers).get("Content-Type")).toBe(
    "application/octet-stream"
  )
  expect((init.body as Blob).size).toBe(4040)
  expect(drafts).toEqual(["Draft words"])
  expect(screen.getByRole("button", { name: "开始语音输入" })).toBeTruthy()
})

test("the time limit stops the wave and waits for confirmation before uploading", async () => {
  const requests: string[] = []
  withFetch((url) => {
    requests.push(url)
    return jsonResponse({ text: "confirmed" })
  })
  const { stop, port, drafts } = await startRecording()
  port.onmessage?.({ data: new Int16Array(1920).buffer })
  act(() => port.onmessage?.({ data: "end" }))
  expect(requests).toHaveLength(0)
  expect(stop.querySelector(".bui-speech-wave")).toBeNull()
  expect(port.onmessage).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "确认转写" }))
  })
  expect(requests).toHaveLength(1)
  expect(drafts).toEqual(["Draft confirmed"])
})

test("closing a draft aborts a pending upload and discards late results", async () => {
  const pending = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  withFetch((_url, init) => {
    signal = init?.signal
    return pending.promise
  })
  const { stop, port, drafts } = await startRecording()
  port.onmessage?.({ data: new Int16Array(1920).buffer })
  fireEvent.click(stop)
  act(() => port.onmessage?.({ data: "end" }))
  expect(signal?.aborted).toBe(false)
  cleanup()
  expect(signal?.aborted).toBe(true)
  await act(async () => pending.resolve(jsonResponse({ text: "late" })))
  expect(drafts).toEqual([])
})
