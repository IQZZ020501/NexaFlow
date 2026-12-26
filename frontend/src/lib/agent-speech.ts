import { fetchApi, type AccessToken } from "@/lib/api-client"
import type { TranslationKey } from "@/i18n"

export type SpeechTarget = {
  token: AccessToken
  workspaceId?: string
  agentId: string
  conversation: string
}

export type CaptureStatus = "starting" | "listening" | "recorded" | "stopping"
type CaptureError = TranslationKey | "microphone-denied"
type Callbacks = {
  status: (status: CaptureStatus) => void
  level: (rms: number) => void
  transcript: (text: string) => void
  end: (error?: CaptureError) => void
}

const rate = 16000
const microphoneFailed = "无法使用麦克风，请检查设备是否连接或被占用。"
const unavailable = "语音模型不可用，请检查配置或权限。"
const failed = "语音识别失败，请重试。"

// Reuse the worklet's mono PCM16 frames for the meter.
function frameLevel(frame: ArrayBuffer) {
  const samples = new Int16Array(frame)
  let energy = 0
  for (const sample of samples) energy += sample * sample
  return Math.sqrt(energy / samples.length) / 32768
}

export function microphoneSupported() {
  return Boolean(
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    window.AudioContext &&
    window.AudioWorkletNode
  )
}

/** Owns the microphone and recording upload for exactly one draft. */
export function captureSpeech(target: SpeechTarget, callbacks: Callbacks) {
  const { token, workspaceId, agentId } = target
  const host = workspaceId
    ? "/workspaces/" + encodeURIComponent(workspaceId)
    : "/public"
  const path =
    "/api/v1" + host + "/agents/" + encodeURIComponent(agentId) + "/speech"
  const controller = new AbortController()
  const { signal } = controller
  const chunks: ArrayBuffer[] = []
  let status: CaptureStatus = "starting"
  let mic: MediaStream | undefined
  let audio: AudioContext | undefined
  let node: AudioWorkletNode | undefined
  let timer: number
  let bytes = 0

  function setStatus(next: CaptureStatus) {
    status = next
    callbacks.status(next)
  }

  function releaseMic() {
    if (node) {
      node.port.onmessage = null
      node.disconnect()
    }
    mic?.getTracks().forEach((track) => {
      track.onended = null
      track.stop()
    })
    if (audio && audio.state !== "closed") void audio.close().catch(() => {})
    node = undefined
    mic = undefined
    audio = undefined
  }

  function cancel() {
    controller.abort()
    window.clearTimeout(timer)
    releaseMic()
    chunks.length = 0
  }

  function end(error?: CaptureError) {
    if (signal.aborted) return
    cancel()
    callbacks.end(error)
  }

  function deadline(ms: number) {
    window.clearTimeout(timer)
    timer = window.setTimeout(
      () => end(status === "starting" ? microphoneFailed : failed),
      ms
    )
  }

  async function submitRecording() {
    setStatus("stopping")
    deadline(80000)
    try {
      const response = await fetchApi(path, {
        method: "POST",
        token,
        signal,
        headers: { "Content-Type": "application/octet-stream" },
        body: new Blob(chunks),
      })
      if (!response.ok)
        return end(
          response.status === 422 || response.status === 403
            ? unavailable
            : failed
        )
      const result = await response.json()
      if (signal.aborted) return
      if (typeof result.text !== "string") return end(failed)
      const text = result.text.trim()
      if (!text) return end("未检测到语音，请重试。")
      callbacks.transcript(text)
      end()
    } catch {
      end(failed)
    }
  }

  function onFrame({ data }: MessageEvent<ArrayBuffer | "end">) {
    if (signal.aborted) return
    if (data === "end") {
      releaseMic()
      if (bytes < rate / 5) return end("未检测到语音，请重试。")
      // The time limit must never trigger an upload without a click.
      if (status === "stopping") void submitRecording()
      else {
        window.clearTimeout(timer)
        setStatus("recorded")
      }
      return
    }
    if (status === "listening") callbacks.level(frameLevel(data))
    bytes += data.byteLength
    chunks.push(data)
  }

  function listen() {
    if (!audio || !mic || signal.aborted || node) return
    if (audio.sampleRate < rate) return end("当前浏览器不支持语音转文字")
    node = new AudioWorkletNode(audio, "agent-microphone", {
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { rate, frameMs: 120 },
    })
    node.port.onmessage = onFrame
    node.onprocessorerror = () => end(failed)
    audio.createMediaStreamSource(mic).connect(node)
    // The processor writes silence to its output. Do not play mic audio locally.
    node.connect(audio.destination)
    deadline(66000)
    setStatus("listening")
  }

  async function start() {
    deadline(30000)
    try {
      audio = new AudioContext()
      await audio.resume()
      if (signal.aborted) return
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
      })
      if (signal.aborted) return releaseMic()
      for (const track of mic.getTracks()) track.onended = () => end(failed)
      await audio.audioWorklet.addModule("/agent-microphone.js")
      if (signal.aborted) return
      listen()
    } catch (error) {
      end(
        error instanceof Error && error.name === "NotAllowedError"
          ? "microphone-denied"
          : microphoneFailed
      )
    }
  }

  void start()
  return {
    cancel,
    stop() {
      if (status === "starting") return end()
      if (status === "recorded") return void submitRecording()
      if (status !== "listening") return
      setStatus("stopping")
      deadline(2500)
      node?.port.postMessage("stop")
    },
  }
}
