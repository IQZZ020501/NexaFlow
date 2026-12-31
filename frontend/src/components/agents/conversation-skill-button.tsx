"use client"

import * as React from "react"
import { ImportIcon, LoaderCircleIcon, PuzzleIcon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { SkillDialog } from "@/components/tools/skill-dialog"
import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalSession } from "@/contexts/session-context"
import type { PreviewArtifact } from "@/lib/agent-artifacts"
import {
  inspectSkillImport,
  previewConversationSkill,
  type ConversationSkillDraft,
  type SkillDraft,
} from "@/lib/api/agent-skills"
import { ApiError, requestBlob } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

function useSkillSession(workspaceId?: string) {
  const session = useOptionalSession()
  if (!session?.isAuthenticated || !session.me) return null
  const { me } = session
  if (
    !me.user.is_global_admin &&
    !me.memberships.some(
      (item) =>
        (!workspaceId || item.workspace_id === workspaceId) &&
        (item.role === "admin" || item.role === "member")
    )
  )
    return null
  return {
    userId: me.user.id,
    getToken: session.getToken,
    notify: session.notify,
  }
}

export function ArtifactSkillButton({
  artifact,
  workspaceId,
  requestedBy,
}: {
  artifact: PreviewArtifact
  workspaceId: string
  requestedBy?: string
}) {
  const session = useSkillSession(workspaceId)
  const { t } = useLanguage()
  const [draft, setDraft] = React.useState<SkillDraft | null>(null)
  const [busy, setBusy] = React.useState(false)
  const trigger = React.useRef<HTMLButtonElement>(null)
  if (!session || (requestedBy !== undefined && session.userId !== requestedBy))
    return null
  const { getToken, notify } = session

  async function inspect() {
    setBusy(true)
    try {
      // Read the immutable file as the current member. The event hint only
      // controls discoverability. The workspace importer validates it again.
      const blob = await requestBlob(artifact.downloadUrl, {
        token: getToken,
        credentials: "omit",
        signal: AbortSignal.timeout(30_000),
      })
      const file = new File([blob], artifact.filename, { type: blob.type })
      setDraft(await inspectSkillImport(getToken, workspaceId, file))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="outline"
        disabled={busy}
        aria-busy={busy}
        title={t("导入技能")}
        onClick={() => void inspect()}
      >
        {busy ? (
          <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
        ) : (
          <ImportIcon />
        )}
        <span className="max-sm:sr-only">
          {t(busy ? "导入中" : "导入技能")}
        </span>
      </Button>
      {draft && (
        <SkillDialog
          open
          onOpenChange={(open) => {
            if (!open) setDraft(null)
          }}
          token={getToken}
          workspaceId={workspaceId}
          conversationDraft={draft}
          onMessage={notify}
          onSaved={() => undefined}
          returnFocusRef={trigger}
        />
      )}
    </>
  )
}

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
  const session = useSkillSession(workspaceId)
  const { t } = useLanguage()
  const [confirm, dialog] = useConfirmDialog()
  const [busy, setBusy] = React.useState(false)
  const [draft, setDraft] = React.useState<ConversationSkillDraft | null>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  if (!session || !agentId || (workspaceId && session.userId !== requestedBy))
    return null
  const { getToken, notify } = session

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
