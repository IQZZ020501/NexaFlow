"use client"

import * as React from "react"
import Image from "next/image"
import { LoaderCircleIcon } from "lucide-react"
import { renderSVG } from "uqr"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { PageLoading } from "@/components/app/page-loading"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { weixinChannel, type WeixinSettings } from "@/lib/api/weixin"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

const spinner = (
  <LoaderCircleIcon
    aria-hidden="true"
    className="size-4 shrink-0 motion-safe:animate-spin"
  />
)

function WeixinQRCode({ src, scanned }: { src: string; scanned: boolean }) {
  const { t } = useLanguage()
  return (
    <div className="space-y-2 text-center">
      <div className="mx-auto aspect-square w-52 max-w-full">
        {src ? (
          <Image
            src={src}
            alt={t("微信绑定二维码")}
            width={208}
            height={208}
            className="size-full"
          />
        ) : (
          <div
            aria-hidden="true"
            className="grid size-full place-items-center rounded-lg bg-muted/50"
          >
            <Image
              src="/integration-icons/weixin.svg"
              alt=""
              width={32}
              height={32}
              className="col-start-1 row-start-1"
            />
            <LoaderCircleIcon
              strokeWidth={1}
              className="col-start-1 row-start-1 size-16 text-primary motion-safe:animate-spin"
            />
          </div>
        )}
      </div>
      <p
        role="status"
        className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        {src &&
          (scanned ? (
            spinner
          ) : (
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
            />
          ))}
        {t(
          !src
            ? "正在获取微信二维码…"
            : scanned
              ? "已扫码，请在微信中确认。"
              : "请用本人微信扫码，切勿分享二维码。"
        )}
      </p>
    </div>
  )
}

export function WeixinDialog({
  token,
  workspaceId,
  targetAgentId,
  onConnectionChange,
  onClose,
  onCloseAutoFocus,
}: {
  token: AccessToken
  workspaceId: string
  targetAgentId?: string
  onConnectionChange?: (connected: boolean) => void
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const { t } = useLanguage()
  const { notify } = useSession()
  const [confirm, confirmDialog] = useConfirmDialog()
  const api = React.useMemo(
    () => weixinChannel(token, workspaceId),
    [token, workspaceId]
  )
  const [settings, setSettings] = React.useState<WeixinSettings>()
  const [selection, setSelection] = React.useState("")
  const agent = targetAgentId ?? selection
  const [qr, setQR] = React.useState("")
  const [stage, setStage] = React.useState<"wait" | "scanned" | "pin">("wait")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const [revision, refresh] = React.useReducer((value: number) => value + 1, 0)
  const attempt = React.useRef<string | null>(null)
  const request = React.useRef<AbortController | null>(null)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const startForChat = React.useEffectEvent(() => void start())
  const settingsFailed = React.useEffectEvent((reason: unknown) =>
    setError(getErrorMessage(reason, t))
  )

  React.useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    const signal = controller.signal
    void api
      .settings(signal)
      .then((result) => {
        if (signal.aborted) return
        setError("")
        setSettings(result)
        onConnectionChange?.(result.status === "connected")
        if (!targetAgentId) {
          setSelection(result.agent_id ?? result.agents[0]?.id ?? "")
        } else if (
          result.status !== "connected" &&
          result.agents.some((item) => item.id === targetAgentId)
        ) {
          startForChat()
        }
      })
      .catch((reason) => {
        if (!signal.aborted) settingsFailed(reason)
      })
    return () => {
      controller.abort()
      if (timer.current) clearTimeout(timer.current)
      if (attempt.current) void api.cancel(attempt.current).catch(() => {})
      attempt.current = null
    }
  }, [api, revision, targetAgentId, onConnectionChange])

  function failed(reason: unknown) {
    if (request.current?.signal.aborted) return
    setBusy(false)
    setError(getErrorMessage(reason, t))
    if (attempt.current) void api.cancel(attempt.current).catch(() => {})
    attempt.current = null
    setQR("")
  }

  async function poll(signal: AbortSignal, pin?: string) {
    if (signal.aborted || !attempt.current) return
    try {
      const result = await api.poll(attempt.current, signal, pin)
      if (signal.aborted) return
      setBusy(false)
      if (result.status === "connected") {
        attempt.current = null
        setQR("")
        setSettings(
          (current) =>
            current && {
              ...current,
              status: "connected",
              agent_id: agent,
              last_error: null,
            }
        )
        onConnectionChange?.(true)
        notify("success", t("微信已连接"))
      } else if (result.status === "expired") {
        attempt.current = null
        setQR("")
        setError(t("二维码已失效，请重新获取。"))
      } else {
        setStage(result.status)
        if (result.status !== "pin") {
          timer.current = setTimeout(() => void poll(signal), 1500)
        } else if (pin) {
          setError(t("验证码不正确，请核对手机上的数字。"))
        }
      }
    } catch (reason) {
      if (!signal.aborted) failed(reason)
    }
  }

  async function start() {
    const signal = request.current?.signal
    if (!agent || !signal || busy || attempt.current) return
    setBusy(true)
    setError("")
    try {
      const result = await api.start(agent, signal)
      if (signal.aborted) return
      attempt.current = result.state
      const svg = renderSVG(result.content, { border: 4, pixelSize: 6 })
      setQR(`data:image/svg+xml,${encodeURIComponent(svg)}`)
      setStage("wait")
      setBusy(false)
      void poll(signal)
    } catch (reason) {
      if (!signal.aborted) failed(reason)
    }
  }

  async function disconnect() {
    const signal = request.current?.signal
    if (
      !signal ||
      !(await confirm({
        title: t("断开微信连接？"),
        description: t("停止接收和回复微信消息，已保存的对话和文件将保留。"),
        confirmLabel: t("断开连接"),
        destructive: true,
      }))
    )
      return
    setBusy(true)
    setError("")
    try {
      await api.disconnect(signal)
      if (signal.aborted) return
      onConnectionChange?.(false)
      if (targetAgentId && targetAgentId === settings?.agent_id) {
        onClose()
        return
      }
      setSettings(undefined)
      setBusy(false)
      refresh()
    } catch (reason) {
      if (!signal.aborted) failed(reason)
    }
  }

  const connected = settings?.status === "connected"
  const requestingQR = !connected && busy && !qr
  const target = settings?.agents.find((item) => item.id === targetAgentId)
  const unavailable =
    settings && targetAgentId && !target && settings.agent_id !== targetAgentId
  const linked = settings?.agents.find((item) => item.id === settings.agent_id)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle className="leading-snug break-words">
            {target
              ? t("用微信与「{name}」对话", { name: target.name })
              : t("微信对话")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "所选 Agent 只接收你与微信 ClawBot 的私聊消息和附件。新消息自动跟随最新发布版本。默认开启「完全访问」，已授权的工具会自动运行。强制审批和追问请在网页处理。"
            )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!settings ? (
          !error && <PageLoading className="min-h-16" />
        ) : unavailable ? (
          <p role="alert" className="text-sm text-destructive">
            {t("此 Agent 未发布或不可访问。")}
          </p>
        ) : connected ? (
          <div className="space-y-2 text-sm">
            <p role="status" className="break-words">
              {!linked || settings.last_error === "paused"
                ? t("微信对话已暂停。恢复访问后会自动继续，无需重新扫码。")
                : target && target.id !== linked.id
                  ? t("微信已连接到「{name}」。断开后可扫码接入当前 Agent。", {
                      name: linked.name,
                    })
                  : t("已连接到 {name}，可以在微信中发送消息了。", {
                      name: linked.name,
                    })}
            </p>
            {settings.last_error && settings.last_error !== "paused" && (
              <p role="alert" className="text-destructive">
                {t(
                  settings.last_error === "delivery"
                    ? "上次回复可能未送达，请在网页查看对话。"
                    : "微信连接暂时中断，系统将自动重试。"
                )}
              </p>
            )}
          </div>
        ) : settings.agents.length ? (
          <>
            {!targetAgentId && (
              <Field>
                <FieldLabel htmlFor="weixin-agent">
                  {t("绑定已发布的 Agent")}
                </FieldLabel>
                <FilterDropdown
                  id="weixin-agent"
                  ariaLabel={t("绑定已发布的 Agent")}
                  value={agent}
                  options={settings.agents.map((entry) => ({
                    label: entry.name,
                    value: entry.id,
                  }))}
                  onChange={setSelection}
                  disabled={Boolean(qr) || busy}
                />
              </Field>
            )}
            {settings.status === "reauthorization_required" && !qr && !busy && (
              <p className="text-sm">
                {t("微信授权已失效，请重新扫码。")}
              </p>
            )}
            {(requestingQR || (qr && stage !== "pin")) && (
              <WeixinQRCode src={qr} scanned={stage === "scanned"} />
            )}
            {qr && stage === "pin" && (
              <form
                id="weixin-verify"
                onSubmit={(event) => {
                  event.preventDefault()
                  const signal = request.current?.signal
                  if (signal && !busy) {
                    const input = event.currentTarget.elements.namedItem(
                      "pin"
                    ) as HTMLInputElement
                    const pin = input.value
                    input.value = ""
                    setBusy(true)
                    setError("")
                    void poll(signal, pin)
                  }
                }}
              >
                <Field>
                  <FieldLabel htmlFor="weixin-pin">
                    {t("输入微信显示的验证码")}
                  </FieldLabel>
                  <Input
                    id="weixin-pin"
                    name="pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{1,12}"
                    maxLength={12}
                    required
                    disabled={busy}
                  />
                </Field>
              </form>
            )}
          </>
        ) : (
          <p className="text-sm">
            {t("暂无可绑定的 Agent，请先发布一个 Agent。")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t(qr || requestingQR ? "取消" : "关闭")}
          </Button>
          {unavailable ? null : connected ? (
            <Button
              variant="destructive"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void disconnect()}
            >
              {busy && spinner}
              {t(busy ? "正在断开…" : "断开连接")}
            </Button>
          ) : !settings && error ? (
            <Button
              onClick={() => {
                setError("")
                refresh()
              }}
            >
              {t("重试")}
            </Button>
          ) : qr && stage === "pin" ? (
            <Button
              form="weixin-verify"
              type="submit"
              disabled={busy}
              aria-busy={busy}
            >
              {busy && spinner}
              {t(busy ? "正在验证…" : "确认")}
            </Button>
          ) : settings && !qr && !busy && agent ? (
            <Button onClick={() => void start()}>{t("获取微信二维码")}</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
      {confirmDialog}
    </Dialog>
  )
}
