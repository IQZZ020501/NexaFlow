"use client"

import * as React from "react"
import Image from "next/image"
import { CheckIcon, LoaderCircleIcon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  ResourceCard,
  ResourceCardFooter,
  ResourceCardHeader,
  ResourceCardTitle,
} from "@/components/ui/resource-card"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { AccessToken } from "@/lib/api-client"
import {
  syncIntegrationTools,
  uninstallIntegration,
  type Integration,
  type IntegrationProvider,
} from "@/lib/api/integrations"
import { getErrorMessage } from "@/lib/errors"
import type { integrationCatalog } from "@/lib/integrations"

import { IntegrationDeviceCode } from "./integration-device-code"
import { installStageLabel } from "./integration-loading"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "./use-integration-authorization"

type Action = "install" | "reauthorize" | "remove" | "update"

function InstallTime({
  started,
  expires,
}: {
  started: number
  expires?: number
}) {
  const { t } = useLanguage()
  const [now, setNow] = React.useState(Date.now)
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {expires !== undefined
        ? t("剩余 {seconds} 秒", {
            seconds: Math.max(0, Math.ceil((expires - now) / 1000)),
          })
        : t("已用 {seconds} 秒", {
            seconds: Math.max(0, Math.floor((now - started) / 1000)),
          })}
    </span>
  )
}

export function IntegrationCard({
  token,
  workspaceId,
  entry,
  integration,
  visible,
  showAuthorization,
  onDialog,
  onChange,
}: {
  token: AccessToken
  workspaceId: string
  entry: (typeof integrationCatalog)[number]
  integration?: Integration
  visible: boolean
  showAuthorization: boolean
  onDialog: (dialog: IntegrationProvider | "feishuChat" | null) => void
  onChange: (result: Integration) => void
}) {
  const { t } = useLanguage()
  const { notify } = useSession()
  const [confirm, confirmDialog] = useConfirmDialog()
  const [action, setAction] = React.useState<Action | null>(null)
  const [started, setStarted] = React.useState(0)
  const [error, setError] = React.useState("")
  const active = React.useRef(true)
  React.useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  const { provider } = entry
  const name = t(entry.name)
  const installed = integration?.status === "connected"
  const needsAuthorization = integration?.status === "reauthorization_required"
  const installing = action === "install" || action === "reauthorize"
  const {
    start,
    cancel,
    authorization: device,
    progress,
  } = useIntegrationAuthorization({
    token,
    workspaceId,
    t,
    onConnected(result) {
      onChange(result)
      setAction(null)
      notify(
        "success",
        action === "reauthorize"
          ? t("飞书已重新授权")
          : t("已安装 {name}", { name })
      )
    },
    onError(reason) {
      const message = getErrorMessage(reason, t)
      if (!action || installing) {
        setAction(null)
        setError(message)
      }
      notify("error", t("{name}：{reason}", { name, reason: message }))
    },
  })

  function authorize() {
    if (!integration?.configured || action) return
    onDialog(provider)
    if (provider === "mailbox") return
    const next = installed && provider === "feishu" ? "reauthorize" : "install"
    setError("")
    setStarted(Date.now())
    setAction(next)
    void start(provider, next)
  }

  function cancelAuthorization() {
    if (provider === "mailbox") return
    cancel(provider)
    setAction(null)
    if (showAuthorization) onDialog(null)
  }

  async function manage(next: "update" | "remove") {
    if (action) return
    onDialog(null)
    if (
      next === "remove" &&
      !(await confirm({
        title: t("卸载 {name}？", { name }),
        description: t(
          "卸载后将清除本地授权信息，并停止使用此账号执行新的工具调用。"
        ),
        confirmLabel: t("卸载"),
        destructive: true,
      }))
    )
      return
    setAction(next)
    setError("")
    try {
      const perform =
        next === "update" ? syncIntegrationTools : uninstallIntegration
      const result = await perform(token, workspaceId, provider)
      if (!active.current) return
      onChange(result)
      notify("success", t(next === "update" ? "集成工具已更新" : "集成已卸载"))
    } catch (reason) {
      if (active.current) notify("error", getErrorMessage(reason, t))
    } finally {
      if (active.current) setAction(null)
    }
  }

  if (!visible) return null
  function statusLabel() {
    if (installed) return t("已安装")
    if (installing) return t(device ? "待授权" : "安装中")
    if (error) return t("安装失败")
    return t(needsAuthorization ? "需要重新认证" : "未安装")
  }
  const stage = progress
    ? installStageLabel(progress, t)
    : device
      ? t(device.phase === "application" ? "等待创建飞书应用" : "等待平台授权")
      : t(
          action === "reauthorize" ? "正在获取授权链接…" : "正在安装并验证 CLI…"
        )
  const spinner = (
    <LoaderCircleIcon
      aria-hidden="true"
      className="size-4 shrink-0 motion-safe:animate-spin"
    />
  )
  const time = <InstallTime started={started} expires={device?.expiresAt} />

  return (
    <ResourceCard as="article" aria-label={name}>
      <ResourceCardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <Image
            src={entry.icon}
            alt=""
            aria-hidden="true"
            width={24}
            height={24}
            className="size-6 shrink-0 object-contain"
          />
          <ResourceCardTitle as="h2">{name}</ResourceCardTitle>
        </div>
      </ResourceCardHeader>
      <p className="mt-3 min-h-10 text-sm leading-5 text-muted-foreground">
        {t(entry.description)}
      </p>
      {provider === "mailbox" && installed && integration.mailbox_email && (
        <p className="mt-2 text-sm break-all">{integration.mailbox_email}</p>
      )}
      {installing && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="flex items-center gap-2 text-sm">
            {spinner}
            {stage}
          </p>
          {time}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <ResourceCardFooter className="flex-wrap items-center">
        <Badge
          variant={installed ? "secondary" : error ? "destructive" : "outline"}
        >
          {installed && <CheckIcon className="size-3" />}
          {statusLabel()}
        </Badge>
        <div className="flex flex-wrap items-center gap-2">
          {installing ? (
            <>
              <Button variant="outline" size="sm" onClick={cancelAuthorization}>
                {t("取消")}
              </Button>
              {device && (
                <Button size="sm" onClick={() => onDialog(provider)}>
                  {t("查看授权")}
                </Button>
              )}
            </>
          ) : (
            <>
              {installed && provider === "feishu" && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!integration.configured || Boolean(action)}
                  onClick={() => onDialog("feishuChat")}
                >
                  {t("飞书对话")}
                </Button>
              )}
              {installed &&
                (provider === "feishu" || provider === "mailbox") && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!integration.configured || Boolean(action)}
                    onClick={authorize}
                  >
                    {t(provider === "mailbox" ? "重新绑定" : "重新授权")}
                  </Button>
                )}
              {installed && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!integration.configured || Boolean(action)}
                  onClick={() => void manage("update")}
                >
                  {action === "update" && spinner}
                  {t("更新工具")}
                </Button>
              )}
              {(installed || needsAuthorization) && (
                <Button
                  variant={installed ? "outline" : "ghost"}
                  size="sm"
                  disabled={Boolean(action)}
                  onClick={() => void manage("remove")}
                >
                  {action === "remove" && spinner}
                  {t("卸载")}
                </Button>
              )}
              {!installed && (
                <Button
                  size="sm"
                  disabled={!integration?.configured || Boolean(action)}
                  onClick={authorize}
                >
                  {t(needsAuthorization ? "重新认证" : "安装")}
                </Button>
              )}
            </>
          )}
        </div>
      </ResourceCardFooter>
      {device && showAuthorization && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) onDialog(null)
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {action === "reauthorize"
                  ? t("重新授权飞书")
                  : t("安装 {name}", { name })}
              </DialogTitle>
              <DialogDescription>
                {action === "reauthorize"
                  ? t(
                      "请用原先连接的飞书或 Lark 账号登录。请核对完整权限列表，特别是读取云空间文件清单和搜索文档的权限。取消后会保留原连接。"
                    )
                  : authorizationInstructions(device, t)}
              </DialogDescription>
            </DialogHeader>
            <IntegrationDeviceCode
              provider={device.provider}
              code={device.user_code}
              t={t}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                {spinner}
                {stage}
              </p>
              {time}
            </div>
            <DialogFooter>
              <Button
                variant="ghost"
                className="sm:mr-auto"
                onClick={cancelAuthorization}
              >
                {t("取消")}
              </Button>
              <Button variant="outline" onClick={() => onDialog(null)}>
                {t("收起")}
              </Button>
              <Button asChild>
                <a
                  href={device.authorization_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("前往授权")}
                </a>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {confirmDialog}
    </ResourceCard>
  )
}
