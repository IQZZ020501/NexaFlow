"use client"

import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import Image from "next/image"
import { CheckIcon, LoaderCircleIcon, SearchIcon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { ToolsCatalogTabs } from "@/components/tools/catalog-tabs"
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
import { Input } from "@/components/ui/input"
import {
  ResourceCard,
  ResourceCardFooter,
  ResourceCardHeader,
  ResourceCardTitle,
  resourceCardGridClass,
} from "@/components/ui/resource-card"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import {
  listIntegrations,
  syncIntegrationTools,
  uninstallIntegration,
  type CliIntegrationProvider,
  type Integration,
  type IntegrationProvider,
} from "@/lib/api/integrations"
import { weixinChannel } from "@/lib/api/weixin"
import { getErrorMessage } from "@/lib/errors"
import { integrationCatalog, integrationName } from "@/lib/integrations"

import { FeishuChatDialog } from "./feishu-chat-dialog"
import { IntegrationDeviceCode } from "./integration-device-code"
import { MailboxDialog } from "./mailbox-dialog"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "./use-integration-authorization"
import { WeixinDialog } from "./weixin-dialog"

export function IntegrationsPage() {
  const { getToken, isAuthenticated, me, selectedWorkspaceId } = useSession()
  const token = isAuthenticated ? getToken : null
  if (!token || !me || !selectedWorkspaceId) return null
  return (
    <IntegrationsCatalog
      key={`${me.user.id}:${selectedWorkspaceId}`}
      token={token}
      workspaceId={selectedWorkspaceId}
    />
  )
}

export function IntegrationsCatalog({
  token,
  workspaceId,
}: {
  token: AccessToken
  workspaceId: string
}) {
  const { t } = useLanguage()
  const { notify } = useSession()
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [integrations, setIntegrations] = React.useState<Integration[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [query, setQuery] = React.useState("")
  const [weixinOpen, setWeixinOpen] = React.useState(false)
  const [weixinConnected, setWeixinConnected] = React.useState<boolean>()
  const [feishuChat, setFeishuChat] = React.useState(false)
  const [mailbox, setMailbox] = React.useState<Integration | null>(null)
  const [busy, setBusy] = React.useState<{
    provider: IntegrationProvider
    action: "install" | "reauthorize" | "update" | "remove"
  } | null>(null)
  const active = React.useRef(true)
  const requestId = React.useRef(0)
  const actionPending = React.useRef(false)

  const load = React.useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const result = await listIntegrations(token, workspaceId)
      if (active.current && id === requestId.current) setIntegrations(result)
    } catch (nextError) {
      if (active.current && id === requestId.current)
        setError(getErrorMessage(nextError, t))
    } finally {
      if (active.current && id === requestId.current) setLoading(false)
    }
  }, [token, workspaceId, t])

  React.useEffect(() => {
    active.current = true
    // Load persisted installation state when this account context mounts.
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    return () => {
      active.current = false
      requestId.current += 1
    }
  }, [load])

  React.useEffect(() => {
    // The dialog takes over status updates as soon as it opens.
    if (weixinOpen || weixinConnected !== undefined) return
    const controller = new AbortController()
    void weixinChannel(token, workspaceId)
      .settings(controller.signal)
      .then(({ status }) => {
        if (!controller.signal.aborted) setWeixinConnected(status === "connected")
      })
      .catch(() => {
        // Keep the neutral channel label. Opening the dialog retries the lookup.
      })
    return () => controller.abort()
  }, [token, workspaceId, weixinOpen, weixinConnected])

  function replaceIntegration(result: Integration) {
    setIntegrations((current) =>
      current.map((entry) =>
        entry.provider === result.provider ? result : entry
      )
    )
  }

  const { start, cancel, authorization: device } = useIntegrationAuthorization({
    token,
    workspaceId,
    t,
    onConnected(result) {
      replaceIntegration(result)
      setBusy(null)
      actionPending.current = false
      notify(
        "success",
        t(busy?.action === "reauthorize" ? "飞书已重新授权" : "集成已安装")
      )
    },
    onError(error) {
      setBusy(null)
      actionPending.current = false
      notify("error", getErrorMessage(error, t))
    },
  })

  function authorize(integration: Integration) {
    if (!integration.configured || actionPending.current) return
    if (integration.provider === "mailbox") {
      setMailbox(integration)
      return
    }
    const action =
      integration.provider === "feishu" && integration.status === "connected"
        ? "reauthorize"
        : "install"
    actionPending.current = true
    setBusy({ provider: integration.provider, action })
    void start(integration.provider, action)
  }

  function cancelAuthorization(provider: CliIntegrationProvider) {
    cancel(provider)
    setBusy(null)
    actionPending.current = false
  }

  async function remove(provider: IntegrationProvider) {
    if (actionPending.current) return
    if (
      !(await confirmAction({
        title: t("卸载 {name}？", { name: t(integrationName(provider)) }),
        description: t(
          "卸载后将清除本地授权信息，并停止使用此账号执行新的工具调用。"
        ),
        confirmLabel: t("卸载"),
        destructive: true,
      }))
    )
      return
    actionPending.current = true
    setBusy({ provider, action: "remove" })
    try {
      const result = await uninstallIntegration(token, workspaceId, provider)
      if (!active.current) return
      replaceIntegration(result)
      notify("success", t("集成已卸载"))
    } catch (nextError) {
      if (active.current) notify("error", getErrorMessage(nextError, t))
    } finally {
      if (active.current) {
        setBusy(null)
        actionPending.current = false
      }
    }
  }

  async function updateTools(provider: IntegrationProvider) {
    if (actionPending.current) return
    actionPending.current = true
    setBusy({ provider, action: "update" })
    try {
      const result = await syncIntegrationTools(token, workspaceId, provider)
      if (!active.current) return
      replaceIntegration(result)
      notify("success", t("集成工具已更新"))
    } catch (nextError) {
      if (active.current) notify("error", getErrorMessage(nextError, t))
    } finally {
      if (active.current) {
        setBusy(null)
        actionPending.current = false
      }
    }
  }

  const weixinDescription = t("用微信 ClawBot 与已发布的 Agent 私聊，收发消息、图片和文件。")
  const showWeixin = `WeChat Weixin iLink ${t("微信")} ${weixinDescription}`
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase())
  const filtered = integrationCatalog.filter((entry) =>
    `${t(entry.name)} ${t(entry.description)}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  )
  return (
    <div className="min-w-0 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("工具")}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {t(
            integrations.some(
              (entry) => entry.provider !== "mailbox" && !entry.configured
            )
              ? "微信和邮箱可直接连接。其他集成需要管理员启用 OpenSandbox。"
              : "在此管理你的个人账号连接。首次使用时，分别确认每个 Agent 的访问范围。"
          )}
        </p>
      </div>
      <div
        role="search"
        className="flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="relative min-w-0 sm:w-[320px]">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            role="searchbox"
            aria-label={t("搜索集成")}
            placeholder={t("搜索集成")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-9"
          />
        </div>
        <ToolsCatalogTabs activeKind="integration" />
      </div>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("正在加载集成")}
        </p>
      ) : error ? (
        <div role="alert" className="space-y-3 text-sm text-destructive">
          <p>{error}</p>
          <Button variant="outline" onClick={() => void load()}>
            {t("重试")}
          </Button>
        </div>
      ) : (
        <div className={resourceCardGridClass}>
          {filtered.map((entry) => {
            const integration = integrations.find(
              (item) => item.provider === entry.provider
            )
            const installed = integration?.status === "connected"
            const needsAuthorization =
              integration?.status === "reauthorization_required"
            const action =
              busy?.provider === entry.provider ? busy.action : null
            return (
              <ResourceCard
                key={entry.provider}
                as="article"
                aria-label={t(entry.name)}
              >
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
                    <ResourceCardTitle as="h2">
                      {t(entry.name)}
                    </ResourceCardTitle>
                  </div>
                </ResourceCardHeader>
                <p className="mt-3 min-h-10 text-sm leading-5 text-muted-foreground">
                  {t(entry.description)}
                </p>
                {entry.provider === "mailbox" &&
                installed &&
                integration.mailbox_email ? (
                  <p className="mt-2 text-sm break-all">
                    {integration.mailbox_email}
                  </p>
                ) : null}
                {action === "install" && !device ? (
                  <p
                    role="status"
                    className="mt-2 text-sm text-muted-foreground"
                  >
                    {t("正在安装并验证 CLI…")}
                  </p>
                ) : null}
                <ResourceCardFooter className="flex-wrap items-center">
                  <Badge variant={installed ? "secondary" : "outline"}>
                    {installed ? <CheckIcon className="size-3" /> : null}
                    {t(
                      installed
                        ? "已安装"
                        : needsAuthorization
                          ? "需要重新认证"
                          : "未安装"
                    )}
                  </Badge>
                  <div className="flex flex-wrap items-center gap-2">
                    {installed && entry.provider === "feishu" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!integration.configured || Boolean(busy)}
                        onClick={() => setFeishuChat(true)}
                      >
                        {t("飞书对话")}
                      </Button>
                    ) : null}
                    {installed &&
                    (entry.provider === "feishu" ||
                      entry.provider === "mailbox") ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!integration.configured || Boolean(busy)}
                        onClick={() => authorize(integration)}
                      >
                        {action === "reauthorize" ? (
                          <LoaderCircleIcon className="animate-spin" />
                        ) : null}
                        {t(
                          entry.provider === "mailbox" ? "重新绑定" : "重新授权"
                        )}
                      </Button>
                    ) : null}
                    {installed ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!integration.configured || Boolean(busy)}
                        onClick={() => void updateTools(entry.provider)}
                      >
                        {action === "update" ? (
                          <LoaderCircleIcon className="animate-spin" />
                        ) : null}
                        {t("更新工具")}
                      </Button>
                    ) : null}
                    {installed || needsAuthorization ? (
                      <Button
                        variant={installed ? "outline" : "ghost"}
                        size="sm"
                        disabled={Boolean(busy)}
                        onClick={() => void remove(entry.provider)}
                      >
                        {action === "remove" ? (
                          <LoaderCircleIcon className="animate-spin" />
                        ) : null}
                        {t("卸载")}
                      </Button>
                    ) : null}
                    {!installed ? (
                      <Button
                        size="sm"
                        disabled={!integration?.configured || Boolean(busy)}
                        onClick={() => integration && authorize(integration)}
                      >
                        {action === "install" ? (
                          <LoaderCircleIcon className="animate-spin" />
                        ) : null}
                        {t(needsAuthorization ? "重新认证" : "安装")}
                      </Button>
                    ) : null}
                  </div>
                </ResourceCardFooter>
              </ResourceCard>
            )
          })}
          {showWeixin && (
            <ResourceCard as="article" aria-label={t("微信")}>
              <ResourceCardHeader>
                <div className="flex min-w-0 items-center gap-3">
                  <Image src="/integration-icons/weixin.svg" alt="" width={24} height={24} />
                  <ResourceCardTitle as="h2">{t("微信")}</ResourceCardTitle>
                </div>
              </ResourceCardHeader>
              <p className="mt-3 min-h-10 text-sm leading-5 text-muted-foreground">
                {weixinDescription}
              </p>
              <ResourceCardFooter className="flex-wrap items-center">
                <Badge variant={weixinConnected ? "secondary" : "outline"}>
                  {weixinConnected && <CheckIcon className="size-3" />}
                  {t(weixinConnected ? "已接入" : "对话渠道")}
                </Badge>
                <Button size="sm" disabled={Boolean(busy)} onClick={() => setWeixinOpen(true)}>
                  {t("微信对话")}
                </Button>
              </ResourceCardFooter>
            </ResourceCard>
          )}
          {!filtered.length && !showWeixin ? (
            <p className="text-sm text-muted-foreground">
              {t("未找到匹配的集成")}
            </p>
          ) : null}
        </div>
      )}
      {feishuChat && (
        <FeishuChatDialog
          token={token}
          workspaceId={workspaceId}
          onClose={() => setFeishuChat(false)}
        />
      )}
      {weixinOpen && (
        <WeixinDialog
          token={token}
          workspaceId={workspaceId}
          onConnectionChange={setWeixinConnected}
          onClose={() => setWeixinOpen(false)}
        />
      )}
      {mailbox && (
        <MailboxDialog
          token={token}
          workspaceId={workspaceId}
          integration={mailbox}
          onClose={() => setMailbox(null)}
          onConnected={(result) => {
            replaceIntegration(result)
            setMailbox(null)
            notify("success", t("邮箱已绑定"))
          }}
        />
      )}
      {device ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) cancelAuthorization(device.provider)
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {busy?.action === "reauthorize"
                  ? t("重新授权飞书")
                  : t("安装 {name}", {
                      name: t(integrationName(device.provider)),
                    })}
              </DialogTitle>
              <DialogDescription>
                {busy?.action === "reauthorize"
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
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <LoaderCircleIcon className="size-4 animate-spin" />
              {t("等待平台授权")}
            </p>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => cancelAuthorization(device.provider)}
              >
                {t("取消")}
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
      ) : null}
      {confirmDialog}
    </div>
  )
}
