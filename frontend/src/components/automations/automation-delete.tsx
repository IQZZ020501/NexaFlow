"use client"

import { Trash2Icon } from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalMessageCenter } from "@/contexts/message-center-context"
import { useSession } from "@/contexts/session-context"
import { deleteAutomation, type Automation } from "@/lib/api/automations"
import { ApiError } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

export function useAutomationDelete(
  setBusyId: (id: string | null) => void,
  onConflict: () => void
) {
  const { t } = useLanguage()
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } =
    useSession()
  const messageCenter = useOptionalMessageCenter()
  const [confirm, deleteDialog] = useConfirmDialog()

  async function confirmDelete(automation: Automation) {
    if (
      !isAuthenticated ||
      !selectedWorkspaceId ||
      automation.has_active_execution
    )
      return false
    const confirmed = await confirm({
      title: t("删除自动化"),
      description: t("删除自动化说明", { name: automation.name }),
      confirmLabel: t("删除"),
      destructive: true,
    })
    if (!confirmed) return false

    setBusyId(automation.id)
    try {
      await deleteAutomation(getToken, selectedWorkspaceId, automation.id)
      notify("success", t("自动化已删除"))
      if (
        messageCenter?.messages.some(
          (item) =>
            item.kind === "notification" && item.automation_id === automation.id
        )
      ) {
        void messageCenter.refresh()
      }
      return true
    } catch (error) {
      notify("error", getErrorMessage(error, t))
      if (error instanceof ApiError && error.status === 409) onConflict()
      return false
    } finally {
      setBusyId(null)
    }
  }

  return { confirmDelete, deleteDialog }
}

export function AutomationDeleteButton({
  busy,
  hasActiveExecution,
  onDelete,
}: {
  busy: boolean
  hasActiveExecution: boolean
  onDelete: () => void
}) {
  const { t } = useLanguage()
  const reason = hasActiveExecution ? t("自动化删除前需结束任务") : undefined
  return (
    <DisabledButtonHint reason={reason}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        aria-label={t("删除自动化")}
        aria-description={reason}
        title={t("删除自动化")}
        disabled={busy || hasActiveExecution}
        onClick={onDelete}
      >
        <Trash2Icon />
      </Button>
    </DisabledButtonHint>
  )
}
