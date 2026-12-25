"use client"

import * as React from "react"
import { LoaderCircleIcon, PuzzleIcon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { SkillDialog } from "@/components/tools/skill-dialog"
import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalSession } from "@/contexts/session-context"
import {
  previewConversationSkill,
  type ConversationSkillDraft,
} from "@/lib/api/agent-skills"
import { ApiError } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

export function ConversationSkillButton({
  agentId,
  runId,
  workspaceId,
  requestedBy,
}: {
  agentId?: string
  runId: string
  workspaceId?: string
  requestedBy?: string
}) {
  const session = useOptionalSession()
  const { t } = useLanguage()
  const [confirm, dialog] = useConfirmDialog()
  const [busy, setBusy] = React.useState(false)
  const [draft, setDraft] = React.useState<ConversationSkillDraft | null>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  if (!session?.isAuthenticated || !session.me || !agentId) return null
  const { me, getToken, notify } = session
  if (workspaceId && me.user.id !== requestedBy) return null
  if (
    !me.user.is_global_admin &&
    !me.memberships.some(
      (item) =>
        (!workspaceId || item.workspace_id === workspaceId) &&
        (item.role === "admin" || item.role === "member")
    )
  )
    return null

  async function generate(id: string) {
    const approved = await confirm({
      title: t("保存为技能"),
      description: t(
        "将使用本轮模型提炼截至此处最多 5 轮成功问答的文本片段。不会附带文件或工具记录。生成后可检查和修改，再决定是否保存。"
      ),
      confirmLabel: t("生成技能草稿"),
    })
    if (!approved) return
    setBusy(true)
    try {
      setDraft(await previewConversationSkill(getToken, id, runId, workspaceId))
    } catch (error) {
      notify(
        "error",
        error instanceof ApiError && error.status === 502
          ? t("技能草稿生成失败，请稍后重试。")
          : getErrorMessage(error, t)
      )
    } finally {
      setBusy(false)
    }
  }

  const label = t(busy ? "正在生成技能草稿" : "保存为技能")
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="icon-xs"
        variant="ghost"
        className="mt-1 text-muted-foreground"
        aria-label={label}
        title={label}
        aria-busy={busy}
        disabled={busy}
        onClick={() => void generate(agentId)}
      >
        {busy ? (
          <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
        ) : (
          <PuzzleIcon />
        )}
      </Button>
      {dialog}
      {draft && (
        <SkillDialog
          open
          onOpenChange={(open) => {
            if (!open) setDraft(null)
          }}
          token={getToken}
          workspaceId={draft.workspace_id}
          conversationDraft={draft}
          onMessage={notify}
          onSaved={() => undefined}
          returnFocusRef={trigger}
        />
      )}
    </>
  )
}
