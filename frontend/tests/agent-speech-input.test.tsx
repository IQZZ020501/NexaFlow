/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { AgentSpeechInput } from "@/components/agents/agent-speech-input"
import { cleanup, fireEvent, renderPage, screen } from "./helpers/dom"

afterEach(() => {
  cleanup()
  for (const key of ["isSecureContext", "AudioContext", "AudioWorkletNode"]) {
    Reflect.deleteProperty(window, key)
  }
  Reflect.deleteProperty(navigator, "mediaDevices")
})

function renderSpeechInput(
  getUserMedia = async () => ({ getTracks: () => [] }),
  onError: (message: string) => void = () => {}
) {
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
        mode: "RECORDING",
        agentId: "agent",
        conversation: "chat",
        token: "test",
      }}
      value=""
      onChange={() => {}}
      onError={onError}
      disabled={false}
    />
  )
  return port
}

async function startRecording() {
  const port = renderSpeechInput()
  fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
  const stop = await screen.findByRole("button", { name: "停止语音输入" })
  return { stop, port }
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

test("the wave stops when the recording reaches its time limit", async () => {
  const { stop, port } = await startRecording()
  port.onmessage?.({ data: new Int16Array(1920).buffer })
  act(() => port.onmessage?.({ data: "end" }))
  expect(screen.getByRole("button", { name: "确认转写" })).toBeTruthy()
  expect(stop.querySelector(".bui-speech-wave")).toBeNull()
  expect(port.onmessage).toBeNull()
})
