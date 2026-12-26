/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { AgentSpeechInput } from "@/components/agents/agent-speech-input"
import { LanguageProvider } from "@/contexts/language-provider"
import { captureSpeech, microphoneSupported } from "@/lib/agent-speech"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  renderPage,
  resetFetch,
  screen,
  withFetch,
} from "./helpers/dom"

const originalSetTimeout = window.setTimeout
const originalClearTimeout = window.clearTimeout

afterEach(() => {
  cleanup()
  resetFetch()
  window.setTimeout = originalSetTimeout
  window.clearTimeout = originalClearTimeout
  for (const key of ["isSecureContext", "AudioContext", "AudioWorkletNode"]) {
    Reflect.deleteProperty(window, key)
  }
  Reflect.deleteProperty(navigator, "mediaDevices")
})

type FakeAudioSetup = {
  sampleRate?: number
  audioState?: AudioContextState
  closeRejects?: boolean
  resumeDeferred?: Promise<void>
  getUserMedia?: () => Promise<{
    getTracks: () => Array<{ stop: () => void; onended: (() => void) | null }>
  }>
  addModule?: () => Promise<void>
}

function installFakeAudio(setup: FakeAudioSetup = {}) {
  const port = {
    onmessage: null as
      | ((event: { data: ArrayBuffer | "end" }) => void)
      | null,
    posted: [] as unknown[],
    postMessage(msg: unknown) {
      this.posted.push(msg)
    },
  }
  let createdNode: {
    port: typeof port
    onprocessorerror: (() => void) | null
    disconnected: boolean
    connect: () => void
    disconnect: () => void
  } | null = null
  let closedCount = 0
  const track = {
    stopped: false,
    onended: null as (() => void) | null,
    stop() {
      this.stopped = true
    },
  }

  Object.assign(window, {
    isSecureContext: true,
    AudioContext: class {
      sampleRate = setup.sampleRate ?? 48000
      state: AudioContextState = setup.audioState ?? "running"
      destination = {}
      audioWorklet = {
        addModule: setup.addModule ?? (async () => {}),
      }
      async resume() {
        if (setup.resumeDeferred) await setup.resumeDeferred
      }
      async close() {
        closedCount += 1
        if (setup.closeRejects) throw new Error("close failed")
      }
      createMediaStreamSource() {
        return { connect() {} }
      }
    },
    AudioWorkletNode: class {
      port = port
      onprocessorerror: (() => void) | null = null
      disconnected = false
      constructor() {
        const record = (inst: typeof createdNode) => {
          createdNode = inst
        }
        record(this)
      }
      connect() {}
      disconnect() {
        this.disconnected = true
      }
    },
  })
  Object.assign(navigator, {
    mediaDevices: {
      getUserMedia:
        setup.getUserMedia ??
        (async () => ({
          getTracks: () => [track],
        })),
    },
  })

  return {
    port,
    track,
    getNode: () => createdNode,
    getClosedCount: () => closedCount,
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe("agent-speech coverage", () => {
  test("microphoneSupported reflects browser capabilities", () => {
    expect(microphoneSupported()).toBe(false)
    installFakeAudio()
    expect(microphoneSupported()).toBe(true)
    Object.assign(window, { isSecureContext: false })
    expect(microphoneSupported()).toBe(false)
  })

  test("workspace speech path, HTTP error codes, invalid payload, empty text and network failure", async () => {
    const requests: string[] = []
    let mode: "422" | "403" | "500" | "bad-json" | "empty" | "throw" | "ok" =
      "422"
    withFetch((url) => {
      requests.push(url)
      if (mode === "throw") return Promise.reject(new Error("offline"))
      if (mode === "422") return jsonResponse({ detail: "no model" }, 422)
      if (mode === "403") return jsonResponse({ detail: "forbidden" }, 403)
      if (mode === "500") return jsonResponse({ detail: "boom" }, 500)
      if (mode === "bad-json") return jsonResponse({ text: 123 })
      if (mode === "empty") return jsonResponse({ text: "   " })
      return jsonResponse({ text: "  hello world  " })
    })

    for (const [nextMode, expectedError] of [
      ["422", "语音模型不可用，请检查配置或权限。"],
      ["403", "语音模型不可用，请检查配置或权限。"],
      ["500", "语音识别失败，请重试。"],
      ["bad-json", "语音识别失败，请重试。"],
      ["empty", "未检测到语音，请重试。"],
      ["throw", "语音识别失败，请重试。"],
      ["ok", undefined],
    ] as const) {
      mode = nextMode
      const env = installFakeAudio({ closeRejects: true })
      const ended: Array<string | undefined> = []
      const transcripts: string[] = []
      const handle = captureSpeech(
        {
          token: "tok",
          workspaceId: "ws/1",
          agentId: "ag/1",
          conversation: "c1",
        },
        {
          status() {},
          level() {},
          transcript: (text) => transcripts.push(text),
          end: (error) => ended.push(error),
        }
      )
      await flushMicrotasks()
      // Send enough bytes (>= 3200)
      env.port.onmessage?.({ data: new Int16Array(2000).buffer })
      handle.stop()
      // Calling stop again while stopping is a no-op
      handle.stop()
      // Sending another chunk while stopping accumulates without calling level
      env.port.onmessage?.({ data: new Int16Array(100).buffer })
      env.port.onmessage?.({ data: "end" })
      await flushMicrotasks()
      await new Promise((resolve) => originalSetTimeout(resolve, 0))
      expect(ended).toEqual([expectedError])
      if (nextMode === "ok") {
        expect(transcripts).toEqual(["hello world"])
      }
      expect(env.track.stopped).toBe(true)
    }
    expect(requests[0]).toContain("/api/v1/workspaces/ws%2F1/agents/ag%2F1/speech")
  })

  test("rejects low sampleRate, too-short recording, processor error, track ended and closed AudioContext", async () => {
    // Low sampleRate
    installFakeAudio({ sampleRate: 8000, audioState: "closed" })
    const lowEnded: Array<string | undefined> = []
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => lowEnded.push(err),
      }
    )
    await flushMicrotasks()
    expect(lowEnded).toEqual(["当前浏览器不支持语音转文字"])

    // Short recording (< 3200 bytes)
    const shortEnv = installFakeAudio()
    const shortEnded: Array<string | undefined> = []
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => shortEnded.push(err),
      }
    )
    await flushMicrotasks()
    shortEnv.port.onmessage?.({ data: new Int16Array(10).buffer })
    shortEnv.port.onmessage?.({ data: "end" })
    expect(shortEnded).toEqual(["未检测到语音，请重试。"])
    // Late frame after abort is ignored
    shortEnv.port.onmessage?.({ data: new Int16Array(10).buffer })

    // Processor error
    const procEnv = installFakeAudio()
    const procEnded: Array<string | undefined> = []
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => procEnded.push(err),
      }
    )
    await flushMicrotasks()
    procEnv.getNode()?.onprocessorerror?.()
    expect(procEnded).toEqual(["语音识别失败，请重试。"])

    // Track ended while listening
    const trackEnv = installFakeAudio()
    const trackEnded: Array<string | undefined> = []
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => trackEnded.push(err),
      }
    )
    await flushMicrotasks()
    trackEnv.track.onended?.()
    expect(trackEnded).toEqual(["语音识别失败，请重试。"])
  })

  test("handles cancel/stop during startup stages and deadline timeouts", async () => {
    // 1. Stop while starting cancels cleanly via end()
    const resume1 = Promise.withResolvers<void>()
    installFakeAudio({ resumeDeferred: resume1.promise })
    const stopStartEnded: Array<string | undefined> = []
    const h1 = captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => stopStartEnded.push(err),
      }
    )
    h1.stop()
    resume1.resolve()
    await flushMicrotasks()
    expect(stopStartEnded).toEqual([undefined])

    // 2. Cancel during getUserMedia releases mic tracks
    const micDeferred = Promise.withResolvers<{
      getTracks: () => Array<{ stop: () => void; onended: (() => void) | null }>
    }>()
    let stoppedTrack = false
    installFakeAudio({ getUserMedia: () => micDeferred.promise })
    const h2 = captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      { status() {}, level() {}, transcript() {}, end() {} }
    )
    await flushMicrotasks()
    h2.cancel()
    micDeferred.resolve({
      getTracks: () => [
        {
          onended: null,
          stop: () => {
            stoppedTrack = true
          },
        },
      ],
    })
    await flushMicrotasks()
    expect(stoppedTrack).toBe(true)

    // 3. Cancel during addModule exits early
    const modDeferred = Promise.withResolvers<void>()
    installFakeAudio({ addModule: () => modDeferred.promise })
    const statuses3: string[] = []
    const h3 = captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status: (s) => statuses3.push(s),
        level() {},
        transcript() {},
        end() {},
      }
    )
    await flushMicrotasks()
    h3.cancel()
    modDeferred.resolve()
    await flushMicrotasks()
    expect(statuses3).toEqual([])

    // 4. Deadline fires during starting and during listening
    const timers: Array<() => void> = []
    window.setTimeout = ((fn: () => void) => {
      timers.push(fn)
      return timers.length
    }) as unknown as typeof window.setTimeout
    window.clearTimeout = (() => {}) as typeof window.clearTimeout

    const startTimeoutEnded: Array<string | undefined> = []
    const neverResume = new Promise<void>(() => {})
    installFakeAudio({ resumeDeferred: neverResume })
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => startTimeoutEnded.push(err),
      }
    )
    timers.at(-1)?.()
    expect(startTimeoutEnded).toEqual([
      "无法使用麦克风，请检查设备是否连接或被占用。",
    ])

    const listenTimeoutEnded: Array<string | undefined> = []
    installFakeAudio()
    captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript() {},
        end: (err) => listenTimeoutEnded.push(err),
      }
    )
    await flushMicrotasks()
    timers.at(-1)?.()
    expect(listenTimeoutEnded).toEqual(["语音识别失败，请重试。"])
  })

  test("cancel after response.json resolves discards transcript", async () => {
    const jsonDeferred = Promise.withResolvers<{ text: string }>()
    withFetch(() => {
      return {
        ok: true,
        status: 200,
        json: () => jsonDeferred.promise,
      } as unknown as Response
    })
    const env = installFakeAudio()
    const transcripts: string[] = []
    const handle = captureSpeech(
      { token: "t", agentId: "a", conversation: "c" },
      {
        status() {},
        level() {},
        transcript: (t) => transcripts.push(t),
        end() {},
      }
    )
    await flushMicrotasks()
    env.port.onmessage?.({ data: new Int16Array(2000).buffer })
    handle.stop()
    env.port.onmessage?.({ data: "end" })
    await flushMicrotasks()
    handle.cancel()
    jsonDeferred.resolve({ text: "late" })
    await flushMicrotasks()
    expect(transcripts).toEqual([])
  })
})

describe("AgentSpeechInput coverage", () => {
  test("unsupported browser disables button and shows unsupported title", () => {
    renderPage(
      <AgentSpeechInput
        target={{ agentId: "a", conversation: "c", token: "t" }}
        value=""
        onChange={() => {}}
        onError={() => {}}
        disabled={false}
      />
    )
    const btn = screen.getByRole("button", { name: "开始语音输入" }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.title).toBe("当前浏览器不支持语音转文字")
  })

  test("cancels active session when value or disabled changes, and enforces 4000-char limit", async () => {
    const env = installFakeAudio()
    withFetch(() => jsonResponse({ text: "abcde" }))
    const drafts: string[] = []
    const errors: string[] = []

    const { rerender } = renderPage(
      <AgentSpeechInput
        target={{ agentId: "a", conversation: "c", token: "t" }}
        value={"x".repeat(3998)}
        onChange={(text) => drafts.push(text)}
        onError={(msg) => errors.push(msg)}
        disabled={false}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
    const stop = await screen.findByRole("button", { name: "停止语音输入" })
    env.port.onmessage?.({ data: new Int16Array(2000).buffer })
    fireEvent.click(stop)
    await act(async () => {
      env.port.onmessage?.({ data: "end" })
    })
    expect(drafts).toEqual([("x".repeat(3998) + " abcde").slice(0, 4000)])
    expect(errors).toEqual(["已达到输入字数上限。"])

    // Start again with empty value (no leading space branch), then change value to trigger reset()
    const env2 = installFakeAudio()
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AgentSpeechInput
          target={{ agentId: "a", conversation: "c", token: "t" }}
          value=""
          onChange={(text) => drafts.push(text)}
          onError={(msg) => errors.push(msg)}
          disabled={false}
        />
      </LanguageProvider>
    )
    fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
    await screen.findByRole("button", { name: "停止语音输入" })
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AgentSpeechInput
          target={{ agentId: "a", conversation: "c", token: "t" }}
          value="typed"
          onChange={(text) => drafts.push(text)}
          onError={(msg) => errors.push(msg)}
          disabled={false}
        />
      </LanguageProvider>
    )
    expect(screen.getByRole("button", { name: "开始语音输入" })).toBeTruthy()
    expect(env2.track.stopped).toBe(true)

    // Starting state button label and cancel click
    const resumePending = Promise.withResolvers<void>()
    installFakeAudio({ resumeDeferred: resumePending.promise })
    fireEvent.click(screen.getByRole("button", { name: "开始语音输入" }))
    const startingBtn = screen.getByRole("button", { name: "正在开启麦克风" })
    expect(startingBtn.textContent).toContain("取消")
    fireEvent.click(startingBtn)
    expect(screen.getByRole("button", { name: "开始语音输入" })).toBeTruthy()
    resumePending.resolve()
  })
})
