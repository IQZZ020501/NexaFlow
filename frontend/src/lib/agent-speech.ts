import { apiUrl, fetchApi, type AccessToken } from "@/lib/api-client"
import type { TranslationKey } from "@/i18n"

export type SpeechTarget = {
  mode: "REALTIME" | "RECORDING"
  token: AccessToken
  workspaceId?: string
  agentId: string
  conversation: string
}

type CaptureStatus = "connecting" | "listening" | "recorded" | "stopping"
type CaptureError = TranslationKey | "microphone-denied"
type Callbacks = {
  status: (status: CaptureStatus) => void
  level: (rms: number) => void
  transcript: (text: string) => void
  end: (error?: CaptureError) => void
}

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

/** Owns the microphone, socket and request for exactly one draft. */
export function captureSpeech(target: SpeechTarget, callbacks: Callbacks) {
  const { mode, token, workspaceId, agentId } = target
  const host = workspaceId
    ? "/workspaces/" + encodeURIComponent(workspaceId)
    : "/public"
  const path =
    "/api/v1" + host + "/agents/" + encodeURIComponent(agentId) + "/speech"
  const controller = new AbortController()
  const { signal } = controller
  const chunks: ArrayBuffer[] = []
  let status: CaptureStatus = "connecting"
  let socket: WebSocket | undefined
  let mic: MediaStream | undefined
  let audio: AudioContext | undefined
  let node: AudioWorkletNode | undefined
  let transcript = ""
  let timer: number
  let bytes = 0
  let rate = 16000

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
    socket?.close()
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
      () => end(status === "connecting" ? unavailable : failed),
      ms
    )
  }

  function show(text: string) {
    transcript = text.trim()
    callbacks.transcript(transcript)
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
      show(result.text)
      end(transcript ? undefined : "未检测到语音，请重试。")
    } catch {
      end(failed)
    }
  }

  function onFrame({ data }: MessageEvent<ArrayBuffer | "end">) {
    if (signal.aborted) return
    if (data === "end") {
      releaseMic()
      if (bytes < rate / 5) return end("未检测到语音，请重试。")
      if (mode === "RECORDING") {
        // The time limit must never trigger an upload without a click.
        if (status === "stopping") void submitRecording()
        else {
          window.clearTimeout(timer)
          setStatus("recorded")
        }
      } else if (socket?.readyState === WebSocket.OPEN) {
        setStatus("stopping")
        deadline(18000)
        socket.send("finish")
      } else end(failed)
      return
    }
    if (status === "listening") callbacks.level(frameLevel(data))
    bytes += data.byteLength
    if (mode === "RECORDING") chunks.push(data)
    else if (
      socket?.readyState === WebSocket.OPEN &&
      socket.bufferedAmount < rate * 4
    )
      socket.send(data)
    else end(transcript ? "实时转写中断，已保留识别结果。" : failed)
  }

  function listen(frameMs: number) {
    if (!audio || !mic || signal.aborted || node) return
    if (audio.sampleRate < rate) return end("当前浏览器不支持语音转文字")
    node = new AudioWorkletNode(audio, "agent-microphone", {
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { rate, frameMs },
    })
    node.port.onmessage = onFrame
    node.onprocessorerror = () => end(failed)
    audio.createMediaStreamSource(mic).connect(node)
    // The processor writes silence to its output. Do not play mic audio locally.
    node.connect(audio.destination)
    deadline(66000)
    setStatus("listening")
  }

  function connect() {
    const url = new URL(apiUrl(path + "/live"), window.location.href)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const ws = new WebSocket(url)
    socket = ws
    ws.onopen = () => {
      if (!signal.aborted)
        ws.send(typeof token === "function" ? token() : token)
    }
    ws.onmessage = ({ data }) => {
      if (signal.aborted) return
      try {
        const message = JSON.parse(data)
        if (
          message.type === "ready" &&
          status === "connecting" &&
          [16000, 24000].includes(message.rate) &&
          [40, 120].includes(message.frame_ms)
        ) {
          rate = message.rate
          listen(message.frame_ms)
        } else if (
          message.type === "transcript" &&
          typeof message.text === "string"
        ) {
          show(message.text)
        } else if (message.type === "done") {
          end(transcript ? undefined : "未检测到语音，请重试。")
        } else end(failed)
      } catch {
        end(failed)
      }
    }
    ws.onclose = () =>
      end(transcript ? "实时转写中断，已保留识别结果。" : unavailable)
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
      if (mode === "REALTIME") connect()
      else listen(120)
    } catch (error) {
      end(
        error instanceof Error && error.name === "NotAllowedError"
          ? "microphone-denied"
          : "无法使用麦克风，请检查设备是否连接或被占用。"
      )
    }
  }

  void start()
  return {
    cancel,
    stop() {
      if (status === "connecting") return end()
      if (status === "recorded") return void submitRecording()
      if (status !== "listening") return
      setStatus("stopping")
      deadline(2500)
      node?.port.postMessage("stop")
    },
  }
}
