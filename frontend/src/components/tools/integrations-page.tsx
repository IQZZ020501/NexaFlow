"use client"

import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import Image from "next/image"
import { CheckIcon } from "lucide-react"

import { ToolsCatalogTabs } from "@/components/tools/catalog-tabs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ResourceSearchInput } from "@/components/resource-folders/resource-list-filters"
import {
  ResourceCard,
  ResourceCardFooter,
  ResourceCardHeader,
  ResourceCardTitle,
  resourceCardGridClass,
} from "@/components/ui/resource-card"
import { useLanguage } from "@/contexts/language-provider"
import { NoWorkspace } from "@/components/app/no-workspace"
import { useSession } from "@/contexts/session-context"
import {
  listIntegrations,
  type Integration,
  type IntegrationProvider,
} from "@/lib/api/integrations"
import { weixinChannel } from "@/lib/api/weixin"
import { getErrorMessage } from "@/lib/errors"
import { integrationCatalog } from "@/lib/integrations"

import { FeishuChatDialog } from "./feishu-chat-dialog"
import { IntegrationCard } from "./integration-card"
import { MailboxDialog } from "./mailbox-dialog"
import { WeixinDialog } from "./weixin-dialog"

export function IntegrationsPage() {
  const { getToken, isAuthenticated, me, selectedWorkspaceId } = useSession()
  const token = isAuthenticated ? getToken : null
  if (!token || !me) return null
  if (!selectedWorkspaceId) return <NoWorkspace />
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
  const [integrations, setIntegrations] = React.useState<Integration[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<unknown>(null)
  const [query, setQuery] = React.useState("")
  const [weixinConnected, setWeixinConnected] = React.useState<boolean>()
  const [dialog, setDialog] = React.useState<
    IntegrationProvider | "feishuChat" | "weixin" | null
  >(null)
  const weixinOpen = dialog === "weixin"
  const mailbox =
    dialog === "mailbox" &&
    integrations.find((item) => item.provider === "mailbox")
  const active = React.useRef(true)
  const requestId = React.useRef(0)

  const load = React.useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const result = await listIntegrations(token, workspaceId)
      if (active.current && id === requestId.current) setIntegrations(result)
    } catch (nextError) {
      if (active.current && id === requestId.current) setError(nextError)
    } finally {
      if (active.current && id === requestId.current) setLoading(false)
    }
  }, [token, workspaceId])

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
    <>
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
        <ResourceSearchInput
          role="searchbox"
          placeholder={t("搜索集成")}
          value={query}
          onChange={(value) => {
            setDialog(null)
            setQuery(value)
          }}
        />
        <ToolsCatalogTabs activeKind="integration" />
      </div>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("正在加载集成")}
        </p>
      ) : error ? (
        <div role="alert" className="space-y-3 text-sm text-destructive">
          <p>{getErrorMessage(error, t)}</p>
          <Button variant="outline" onClick={() => void load()}>
            {t("重试")}
          </Button>
        </div>
      ) : (
        <div className={resourceCardGridClass}>
          {/* Keep each attempt mounted when search temporarily hides its card. */}
          {integrationCatalog.map((entry) => (
            <IntegrationCard
              key={entry.provider}
              token={token}
              workspaceId={workspaceId}
              entry={entry}
              integration={integrations.find(
                (item) => item.provider === entry.provider
              )}
              visible={filtered.includes(entry)}
              showAuthorization={dialog === entry.provider}
              onDialog={setDialog}
              onChange={replaceIntegration}
            />
          ))}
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
                <Button size="sm" onClick={() => setDialog("weixin")}>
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
      {dialog === "feishuChat" && (
        <FeishuChatDialog
          token={token}
          workspaceId={workspaceId}
          onClose={() => setDialog(null)}
        />
      )}
      {weixinOpen && (
        <WeixinDialog
          token={token}
          workspaceId={workspaceId}
          onConnectionChange={setWeixinConnected}
          onClose={() => setDialog(null)}
        />
      )}
      {mailbox && (
        <MailboxDialog
          token={token}
          workspaceId={workspaceId}
          integration={mailbox}
          onClose={() => setDialog(null)}
          onConnected={(result) => {
            replaceIntegration(result)
            setDialog(null)
            notify("success", t("邮箱已绑定"))
          }}
        />
      )}
    </>
  )
}
