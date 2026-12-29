"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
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
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { AccessToken } from "@/lib/api-client"
import {
  disableFeishuChat,
  getFeishuChat,
  type FeishuChatSettings,
} from "@/lib/api/integrations"
import { getErrorMessage } from "@/lib/errors"

import { useIntegrationAuthorization } from "./use-integration-authorization"

export function FeishuChatDialog({
  token,
  workspaceId,
  onClose,
}: {
  token: AccessToken
  workspaceId: string
  onClose: () => void
}) {
  const { t } = useLanguage()
  const { notify } = useSession()
  const [settings, setSettings] = React.useState<FeishuChatSettings>()
  const [agent, setAgent] = React.useState("")
  const [groups, setGroups] = React.useState(false)
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")
  const [revision, refresh] = React.useReducer((value: number) => value + 1, 0)

  React.useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let retries = 0
    async function load(initial: boolean) {
      try {
        const result = await getFeishuChat(
          token,
          workspaceId,
          controller.signal
        )
        if (controller.signal.aborted) return
        setSettings(result)
        if (initial) {
          setError("")
          setAgent(
            result.agents.find((item) => item.id === result.agent_id)?.id ??
              result.agents[0]?.id ??
              ""
          )
          setGroups(result.allow_groups)
        }
        if (
          !result.online &&
          result.agents.some((item) => item.id === result.agent_id) &&
          retries < 12
        ) {
          retries += 1
          timer = setTimeout(() => void load(false), 5000)
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(getErrorMessage(reason, t))
      }
    }
    void load(true)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [token, workspaceId, revision, t])

  function failed(reason: unknown) {
    setPending(false)
    setError(getErrorMessage(reason, t))
  }

  const { start, cancel, authorization } = useIntegrationAuthorization({
    token,
    workspaceId,
    t,
    onConnected() {
      setPending(false)
      setSettings(undefined)
      notify("success", t("飞书对话设置已保存"))
      refresh()
    },
    onError: failed,
  })

  function close() {
    cancel("feishu")
    onClose()
  }

  async function disable() {
    setPending(true)
    try {
      await disableFeishuChat(token, workspaceId)
      notify("success", t("飞书对话已关闭"))
      onClose()
    } catch (reason) {
      failed(reason)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("飞书对话")}</DialogTitle>
          <DialogDescription>
            {authorization
              ? t(
                  "请用已连接的飞书账号确认机器人收发消息权限和事件订阅。取消会保留原设置。"
                )
              : t(
                  "机器人只回复你的文字消息。默认开启「完全访问」，仅使用发布版模型和知识库，不调用个人集成或其他工具。"
                )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {pending || !settings ? (
          !error && (
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <LoaderCircleIcon className="size-4 animate-spin" />
              {t(authorization ? "等待平台授权" : "正在加载")}
            </p>
          )
        ) : (
          <>
            {settings.agent_id && (
              <p role="status" className="text-sm text-muted-foreground">
                {t(
                  !settings.agents.some((item) => item.id === settings.agent_id)
                    ? "此 Agent 未发布或不可访问。"
                    : settings.online
                      ? "已连接"
                      : "机器人尚未连接。若持续离线，请检查飞书应用的机器人权限和长连接事件订阅。"
                )}
              </p>
            )}
            {settings.agents.length ? (
              <>
                <Field>
                  <FieldLabel htmlFor="feishu-chat-agent">
                    {t("绑定已发布的 Agent")}
                  </FieldLabel>
                  <FilterDropdown
                    id="feishu-chat-agent"
                    ariaLabel={t("绑定已发布的 Agent")}
                    value={agent}
                    options={settings.agents.map((entry) => ({
                      label: entry.name,
                      value: entry.id,
                    }))}
                    onChange={setAgent}
                  />
                </Field>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-foreground"
                    checked={groups}
                    onChange={(event) => setGroups(event.target.checked)}
                  />
                  {t("允许我在群里 @机器人，回复对群成员可见")}
                </label>
              </>
            ) : (
              <p className="text-sm">
                {t("暂无可绑定的 Agent，请先发布一个 Agent。")}
              </p>
            )}
          </>
        )}
        <DialogFooter className="flex-wrap">
          {settings?.agent_id && !pending && (
            <Button
              variant="ghost"
              className="sm:mr-auto"
              onClick={() => void disable()}
            >
              {t("关闭飞书对话")}
            </Button>
          )}
          <Button variant="outline" onClick={close}>
            {t(pending ? "取消" : "关闭")}
          </Button>
          {authorization ? (
            <Button asChild>
              <a
                href={authorization.authorization_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("前往授权")}
              </a>
            </Button>
          ) : settings && !pending && settings.agents.length > 0 ? (
            <Button
              disabled={!settings.agents.some((item) => item.id === agent)}
              onClick={() => {
                setError("")
                setPending(true)
                void start("feishu", { agent_id: agent, allow_groups: groups })
              }}
            >
              {t("确认并授权")}
            </Button>
          ) : !settings && error ? (
            <Button onClick={refresh}>{t("刷新")}</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
