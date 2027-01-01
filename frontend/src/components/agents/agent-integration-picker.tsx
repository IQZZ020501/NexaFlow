"use client"

import * as React from "react"
import { CheckIcon, XIcon } from "lucide-react"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { IntegrationDeviceCode } from "@/components/tools/integration-device-code"
import { MailboxDialog } from "@/components/tools/mailbox-dialog"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "@/components/tools/use-integration-authorization"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import type {
  AgentIntegration,
  AgentIntegrationSelection,
} from "@/lib/api/agents"
import { listIntegrations, type Integration } from "@/lib/api/integrations"
import type { AccessToken } from "@/lib/api-client"
import { displayWorkspaceName, hasWorkspaceMembership } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { integrationName, integrationToolName } from "@/lib/integrations"

type PickerProps = {
  workspaceId: string
  integration: AgentIntegration
  selected?: AgentIntegrationSelection
  onSelect: (value: AgentIntegrationSelection) => void
  onClose: () => void
  returnFocus: () => void
  t: TFunction
}

export function AgentIntegrationPicker(props: PickerProps) {
  const { me, getToken, isAuthenticated, workspaces } = useSession()
  const workspace = workspaces.find((entry) => entry.id === props.workspaceId)
  if (
    !me ||
    !isAuthenticated ||
    workspace?.status !== "active" ||
    !hasWorkspaceMembership(me, props.workspaceId)
  )
    return null
  return (
    <PickerDialog
      key={me.user.id}
      {...props}
      token={getToken}
      workspaceName={displayWorkspaceName(workspace, props.t)}
    />
  )
}

function PickerDialog({
  workspaceId,
  workspaceName,
  integration: { provider, operations },
  selected,
  onSelect,
  onClose,
  returnFocus,
  t,
  token,
}: PickerProps & { token: AccessToken; workspaceName: string }) {
  const [account, setAccount] = React.useState<Integration>()
  const [binding, setBinding] = React.useState(false)
  const [error, setError] = React.useState("")
  const [attempt, retry] = React.useReducer((n) => n + 1, 0)
  const name = t(integrationName(provider))
  const { authorization, start, cancel } = useIntegrationAuthorization({
    token,
    workspaceId,
    inChat: true,
    t,
    onConnected(result) {
      setAccount(result)
      setBinding(false)
    },
    onError(reason) {
      setError(getErrorMessage(reason, t))
      setBinding(false)
    },
  })

  React.useEffect(() => {
    let active = true
    listIntegrations(token, workspaceId)
      .then((items) => {
        if (!active) return
        const entry = items.find((item) => item.provider === provider)
        if (entry) setAccount(entry)
        else setError(t("所选集成工具不可用，请重新选择。"))
      })
      .catch((reason) => {
        if (active) setError(getErrorMessage(reason, t))
      })
    return () => {
      active = false
    }
  }, [token, workspaceId, provider, t, attempt])

  function close() {
    if (binding && provider !== "mailbox") cancel(provider)
    onClose()
  }

  const connected = account?.status === "connected"
  const unavailable = account && !account.configured
  const reconnect = account?.status === "reauthorization_required"

  function choice(label: string, operation?: string) {
    const checked =
      selected?.provider === provider && selected.operation === operation
    return (
      <Button
        key={operation ?? ""}
        type="button"
        variant="ghost"
        className="h-auto min-h-9 w-full justify-between gap-2 text-left font-normal whitespace-normal aria-pressed:bg-muted"
        aria-pressed={checked}
        disabled={binding || !account || unavailable}
        onClick={() => {
          onSelect(operation ? { provider, operation } : { provider })
          close()
        }}
      >
        <span className="wrap-anywhere">{label}</span>
        {checked && <CheckIcon aria-hidden="true" />}
      </Button>
    )
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
        onSubmit={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="flex items-center gap-2 text-base">
              <BuiltinToolIcon
                functionName="connect_integration"
                provider={provider}
                className="size-5"
              />
              {name}
            </DialogTitle>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("关闭")}
              title={t("关闭")}
              onClick={close}
            >
              <XIcon />
            </Button>
          </div>
          <DialogDescription className="text-xs leading-5 wrap-anywhere">
            {t(
              "本次仅使用所选集成或操作。连接账号后，如需授权 Agent，发送消息时会请你确认。"
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain text-sm">
          {account && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2">
              <div className="min-w-0 flex-1 text-xs leading-5 wrap-anywhere">
                <p>
                  {workspaceName} ·{" "}
                  {t(
                    unavailable
                      ? "不可用"
                      : connected
                        ? "已连接"
                        : reconnect
                          ? "需要重新认证"
                          : "未连接"
                  )}
                </p>
                {account.mailbox_email && (
                  <p className="text-muted-foreground">
                    {account.mailbox_email}
                  </p>
                )}
              </div>
              {!connected && !unavailable && !binding && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setError("")
                    setBinding(true)
                    if (provider !== "mailbox") void start(provider)
                  }}
                >
                  {t(
                    provider === "mailbox"
                      ? "绑定邮箱"
                      : reconnect
                        ? "重新认证"
                        : "连接账号"
                  )}
                </Button>
              )}
            </div>
          )}
          {unavailable && (
            <p className="text-xs text-muted-foreground">
              {t("安装、更新和运行集成需要 OpenSandbox，请联系管理员启用。")}
            </p>
          )}
          {!account && !error && <p role="status">{t("正在加载集成")}</p>}
          {error && (
            <div role="alert" className="text-destructive">
              {error}
              {!account && (
                <Button
                  type="button"
                  variant="link"
                  onClick={() => {
                    setError("")
                    retry()
                  }}
                >
                  {t("重试")}
                </Button>
              )}
            </div>
          )}
          {binding && provider !== "mailbox" && (
            <div
              role="status"
              className="space-y-2 text-xs text-muted-foreground"
            >
              {authorization ? (
                <>
                  <p>{authorizationInstructions(authorization, t)}</p>
                  <IntegrationDeviceCode
                    provider={provider}
                    code={authorization.user_code}
                    t={t}
                  />
                  <Button size="sm" asChild>
                    <a
                      href={authorization.authorization_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("前往授权")}
                    </a>
                  </Button>
                </>
              ) : (
                t("正在安装并验证 CLI…")
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  cancel(provider)
                  setBinding(false)
                }}
              >
                {t("取消")}
              </Button>
            </div>
          )}
          {account && !unavailable && (
            <>
              {choice(t("本次使用{name}", { name }))}
              <div className="border-t pt-2">
                <p className="px-2 pb-1 text-xs text-muted-foreground">
                  {t("指定操作（可选）")}
                </p>
                {operations.map((operation) =>
                  choice(
                    integrationToolName(`${provider}_${operation}`, t) ??
                      operation,
                    operation
                  )
                )}
              </div>
            </>
          )}
        </div>
        {binding && provider === "mailbox" && account && (
          <MailboxDialog
            integration={account}
            token={token}
            workspaceId={workspaceId}
            onClose={() => setBinding(false)}
            onConnected={(result) => {
              setAccount(result)
              setBinding(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
