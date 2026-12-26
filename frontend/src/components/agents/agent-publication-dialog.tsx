"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { TFunction } from "@/i18n"
import type { Agent, AgentPublicationScope } from "@/lib/api/agents"

export function AgentPublicationDialog({
  agent,
  canManagePublishing,
  pending,
  onPublish,
  onClose,
  t,
}: {
  agent: Agent
  canManagePublishing: boolean
  pending: boolean
  onPublish: (scope: AgentPublicationScope | null) => Promise<boolean>
  onClose: () => void
  t: TFunction
}) {
  const current = agent.published
    ? (agent.publication_scope ?? "workspace")
    : null
  const canPublishToWorkspace =
    canManagePublishing && !agent.is_personal_mailbox
  const [selection, setSelection] = React.useState<AgentPublicationScope>(
    current ?? "private"
  )
  const scope = canPublishToWorkspace ? selection : "private"
  const unchanged = current === scope && !agent.has_unpublished_changes

  async function submit(next: AgentPublicationScope | null) {
    if (await onPublish(next)) onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="grid-cols-1 max-sm:p-4">
        <DialogHeader>
          <DialogTitle>{t("发布范围")}</DialogTitle>
          <DialogDescription>
            {current === "workspace" && scope === "private"
              ? t(
                  "改为私有后，其他成员将无法使用此 Agent，API 和网站嵌入也将停用。"
                )
              : current === "private" && scope === "workspace"
                ? t(
                    "发布到工作空间后，仍然有效的 API Key 和之前启用的网站嵌入将恢复使用。"
                  )
                : t("选择谁可以使用已发布的 Agent。")}
          </DialogDescription>
        </DialogHeader>
        <fieldset
          className="grid gap-3"
          disabled={pending}
          aria-label={t("发布范围")}
        >
          {(["private", "workspace"] as const).map((value) => {
            const isPrivate = value === "private"
            const label = t(isPrivate ? "私有" : "发布到工作空间")
            return (
              <label
                key={value}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-muted/40 has-disabled:cursor-default"
              >
                <input
                  type="radio"
                  name="publication-scope"
                  className="mt-1 size-3.5 shrink-0 accent-primary"
                  aria-label={label}
                  aria-describedby={`publication-${value}-hint`}
                  disabled={!isPrivate && !canPublishToWorkspace}
                  checked={scope === value}
                  onChange={() => setSelection(value)}
                />
                <span className="grid gap-1">
                  <span className="font-medium">{label}</span>
                  <span
                    id={`publication-${value}-hint`}
                    className="text-xs leading-5 text-muted-foreground"
                  >
                    {isPrivate
                      ? t(
                          "仅你本人登录后可使用。支持定时任务，不支持 API、网站嵌入或 Webhook。"
                        )
                      : agent.is_personal_mailbox
                        ? t("绑定个人邮箱的 Agent 只能私有发布。")
                        : canManagePublishing
                          ? t("当前工作空间的所有成员登录后均可使用。")
                          : t("仅工作空间管理员可发布到工作空间。")}
                  </span>
                </span>
              </label>
            )
          })}
        </fieldset>
        <DialogFooter>
          {current && (canManagePublishing || current === "private") ? (
            <Button
              type="button"
              variant="destructive"
              className="sm:mr-auto"
              disabled={pending}
              onClick={() => void submit(null)}
            >
              {t("取消发布")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            {t("取消")}
          </Button>
          <Button
            type="button"
            disabled={pending || unchanged}
            onClick={() => void submit(scope)}
          >
            {pending ? (
              <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
            ) : null}
            {t(current ? "重新发布" : "确认发布")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
