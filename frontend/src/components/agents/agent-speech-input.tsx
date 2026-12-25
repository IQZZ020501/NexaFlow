"use client"

import * as React from "react"
import { LoaderCircleIcon, MicIcon, SquareIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MicrophonePermissionHelp } from "@/components/ui/microphone-permission-help"
import { useLanguage } from "@/contexts/language-provider"
import {
  captureSpeech,
  microphoneSupported,
  type SpeechTarget,
} from "@/lib/agent-speech"

export type { SpeechTarget }

const subscribe = () => () => {}
const serverSupported = () => false

export function AgentSpeechInput({
  target,
  value,
  onChange,
  onError,
  disabled,
}: {
  target: SpeechTarget
  value: string
  onChange: (text: string) => void
  onError: (message: string) => void
  disabled: boolean
}) {
  const { t } = useLanguage()
  const supported = React.useSyncExternalStore(
    subscribe,
    microphoneSupported,
    serverSupported
  )
  const [status, setStatus] = React.useState<
    "idle" | "connecting" | "listening" | "stopping" | "recorded"
  >("idle")
  const [showPermissionHelp, setShowPermissionHelp] = React.useState(false)
  const session = React.useRef<ReturnType<typeof captureSpeech> | null>(null)
  const wave = React.useRef<HTMLSpanElement>(null)
  const expected = React.useRef(value)

  function reset() {
    session.current?.cancel()
    session.current = null
    setStatus("idle")
  }

  React.useLayoutEffect(() => () => session.current?.cancel(), [])
  React.useLayoutEffect(() => {
    if (session.current && (disabled || expected.current !== value)) reset()
  }, [value, disabled])

  function toggle() {
    if (session.current) return session.current.stop()
    setShowPermissionHelp(false)
    const initial = value
    expected.current = value
    setStatus("connecting")
    session.current = captureSpeech(target, {
      status: setStatus,
      level(rms) {
        wave.current?.style.setProperty("--speech-level", String(rms))
      },
      transcript(text) {
        const space = initial && text && !/\s$/.test(initial) ? " " : ""
        const draft = initial + space + text
        expected.current = draft.slice(0, 4000)
        onChange(expected.current)
        if (draft.length >= 4000) {
          reset()
          onError(t("已达到输入字数上限。"))
        }
      },
      end(error) {
        session.current = null
        setStatus("idle")
        if (error === "microphone-denied") setShowPermissionHelp(true)
        else if (error) onError(t(error))
      },
    })
  }

  const idle = status === "idle"
  const busy = status === "connecting" || status === "stopping"
  const label = t(
    idle
      ? "开始语音输入"
      : status === "connecting"
        ? "正在连接语音模型"
        : status === "stopping"
          ? "正在完成转写"
          : status === "recorded"
            ? "确认转写"
            : "停止语音输入"
  )
  const button = (
    <Button
      type="button"
      variant={idle ? "ghost" : "destructive"}
      size={idle ? "icon-sm" : "sm"}
      className={
        idle
          ? "text-muted-foreground hover:text-foreground"
          : "gap-1.5 rounded-full px-3"
      }
      disabled={
        disabled ||
        !supported ||
        status === "stopping" ||
        (idle && value.length >= 4000)
      }
      title={supported ? label : t("当前浏览器不支持语音转文字")}
      aria-label={label}
      aria-pressed={!idle}
      aria-busy={busy}
      onClick={toggle}
    >
      {idle ? (
        <MicIcon />
      ) : busy ? (
        <LoaderCircleIcon className="size-3 animate-spin motion-reduce:animate-none" />
      ) : status === "listening" ? (
        <span
          ref={wave}
          aria-hidden="true"
          className="bui-speech-wave flex h-5 items-center gap-0.5"
        >
          {[8, 12, 16, 18, 16, 12, 8].map((height, index) => (
            <span
              key={index}
              className="w-0.5 rounded-full bg-current"
              style={{ height, animationDelay: `${index * 100 - 900}ms` }}
            />
          ))}
        </span>
      ) : (
        <SquareIcon className="size-2.5 fill-current" strokeWidth={0} />
      )}
      {!idle && (
        <span>
          {t(
            status === "connecting"
              ? "取消"
              : status === "stopping"
                ? "转写中"
                : status === "recorded"
                  ? "确认转写"
                  : "停止"
          )}
        </span>
      )}
    </Button>
  )
  return (
    <MicrophonePermissionHelp
      open={showPermissionHelp}
      onOpenChange={setShowPermissionHelp}
    >
      {button}
    </MicrophonePermissionHelp>
  )
}
