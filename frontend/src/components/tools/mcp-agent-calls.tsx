"use client"

import * as React from "react"
import { useLanguage } from "@/contexts/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { AccessToken } from "@/lib/api-client"
import {
  configureMcpAgentCall,
  getMcpAgentCalls,
  type McpAgentCall,
} from "@/lib/api/mcp"
import { getErrorMessage } from "@/lib/errors"

export function McpAgentCallsDialog({
  token,
  workspaceId,
  serverId,
  onClose,
  onMessage,
}: {
  token: AccessToken
  workspaceId: string
  serverId: string
  onClose: () => void
  onMessage: (kind: "success" | "error", message: string) => void
}) {
  const { t } = useLanguage()
  const [tools, setTools] = React.useState<McpAgentCall[] | null>(null)
  const [version, setVersion] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const tool = tools?.find((item) => item.version_id === version)
  React.useEffect(() => {
    let active = true
    getMcpAgentCalls(token, workspaceId, serverId)
      .then((items) => {
        if (active) setTools(items)
      })
      .catch((reason) => {
        if (active) setError(getErrorMessage(reason, t))
      })
    return () => {
      active = false
    }
  }, [token, workspaceId, serverId, t])

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!tool || busy) return
    const data = new FormData(event.currentTarget)
    const timeout = data.get("timeout")
    setBusy(true)
    setError(null)
    try {
      await configureMcpAgentCall(token, workspaceId, serverId, {
        version_id: tool.version_id,
        policy_revision: tool.policy_revision,
        timeout_seconds: timeout ? Number(timeout) : null,
        subagent_read: tool.can_delegate && data.has("subagent_read"),
      })
      onMessage("success", t("Agent 调用设置已保存"))
      onClose()
    } catch (reason) {
      setError(getErrorMessage(reason, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Agent 调用设置")}</DialogTitle>
          <DialogDescription>
            {t(
              "设置仅适用于新发起的 Agent 任务。已配置长任务契约的工具单独管理。"
            )}
          </DialogDescription>
        </DialogHeader>
        {tools?.length ? (
          <form onSubmit={save}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="mcp-call-tool">{t("选择工具")}</FieldLabel>
                <select
                  id="mcp-call-tool"
                  required
                  disabled={busy}
                  className="h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm"
                  value={version}
                  onChange={(event) => {
                    setVersion(event.target.value)
                    setError(null)
                  }}
                >
                  <option value="">{t("选择工具")}</option>
                  {tools.map((item) => (
                    <option key={item.version_id} value={item.version_id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
              {tool && (
                <React.Fragment key={version}>
                  <Field>
                    <FieldLabel htmlFor="mcp-call-timeout">
                      {t("请求超时（秒）")}
                    </FieldLabel>
                    <Input
                      id="mcp-call-timeout"
                      name="timeout"
                      type="number"
                      min={1}
                      max={300}
                      step={1}
                      defaultValue={tool.timeout_seconds ?? ""}
                      placeholder={String(tool.default_timeout_seconds)}
                      disabled={busy}
                      aria-describedby="mcp-timeout-help"
                    />
                    <FieldDescription id="mcp-timeout-help">
                      {t(
                        "可填 1 至 300 秒，留空使用默认值 {seconds} 秒。实际时长受任务剩余时间限制。",
                        { seconds: tool.default_timeout_seconds }
                      )}
                    </FieldDescription>
                  </Field>
                  {tool.can_delegate && (
                    <Field>
                      <FieldLabel className="leading-snug">
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-primary"
                          name="subagent_read"
                          defaultChecked={tool.subagent_read}
                          disabled={busy}
                          aria-describedby="mcp-delegate-help"
                        />
                        {t("我确认此工具只读，允许子任务调用")}
                      </FieldLabel>
                      <FieldDescription id="mcp-delegate-help">
                        {t(
                          "仅完全访问模式下的子任务可使用此授权。请先核实工具行为，调用可能产生费用。工具版本变更后需重新授权。"
                        )}
                      </FieldDescription>
                    </Field>
                  )}
                </React.Fragment>
              )}
            </FieldGroup>
            <div className="mt-5 flex justify-end">
              <Button type="submit" disabled={!tool || busy}>
                {t(busy ? "保存中" : "保存")}
              </Button>
            </div>
          </form>
        ) : !error ? (
          <p className="text-sm text-muted-foreground">
            {t(tools ? "暂无可用工具" : "正在加载")}
          </p>
        ) : null}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
