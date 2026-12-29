"use client"

import * as React from "react"
import { useParams, useRouter, useSearchParams } from "next/navigation"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { DetailLoading } from "@/components/app/detail-loading"
import { TopLoadingBar } from "@/components/app/top-progress"
import {
  isAutomationExecutionActive,
  manualExecutionDisabledReason,
  WebhookSecretDialog,
  type WebhookSecretDisclosure,
} from "@/components/automations/automation-badges"
import { AutomationConfigPanel } from "@/components/automations/automation-config-panel"
import { useAutomationDelete } from "@/components/automations/automation-delete"
import {
  AutomationDetailHeader,
  type AutomationDetailTab,
} from "@/components/automations/automation-detail-header"
import { AutomationExecutionInspector } from "@/components/automations/automation-execution-inspector"
import { AutomationExecutionList } from "@/components/automations/automation-execution-list"
import { AutomationFormDialog } from "@/components/automations/automation-form-dialog"
import { canKeepSnapshot, useResourcePage } from "@/components/resource-folders/resource-page-cache"
import { type SystemPageSize } from "@/components/system/pagination-footer"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalMessageCenter } from "@/contexts/message-center-context"
import { NoWorkspace } from "@/components/app/no-workspace"
import { useSession } from "@/contexts/session-context"
import { languageLocales } from "@/i18n"
import { fetchApi } from "@/lib/api-client"
import {
  approveAutomationToolCall,
  cancelAutomationExecution,
  executeAutomationNow,
  getAutomation,
  getAutomationExecution,
  listAutomationExecutions,
  pauseAutomation,
  resumeAutomation,
  rotateAutomationWebhookSecret,
  submitAutomationWorkflowForm,
  type Automation,
  type AutomationArtifactLink,
  type AutomationExecutionDetail,
  type AutomationExecutionFilter,
  type AutomationExecutionPage,
} from "@/lib/api/automations"
import { getErrorMessage } from "@/lib/errors"
import { createUuid } from "@/lib/uuid"

export function AutomationDetailPage(props: {
  automationId?: string
  initialExecutionId?: string | null
}) {
  const { selectedWorkspaceId } = useSession()
  const params = useParams<{ id?: string }>()
  return (
    <AutomationDetailContent
      key={`${selectedWorkspaceId}:${props.automationId ?? params?.id}`}
      {...props}
    />
  )
}

function AutomationDetailContent({
  automationId: propAutomationId,
  initialExecutionId,
}: {
  automationId?: string
  initialExecutionId?: string | null
}) {
  const params = useParams<{ id?: string }>()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const { language, t } = useLanguage()
  const messageCenter = useOptionalMessageCenter()
  const [confirm, confirmDialog] = useConfirmDialog()
  const locale = languageLocales[language]

  const automationId = propAutomationId ?? params?.id ?? ""
  const urlExecutionId =
    searchParams.get("execution") ?? initialExecutionId ?? null

  const [activeTab, setActiveTab] = React.useState<AutomationDetailTab>(
    searchParams.get("tab") === "config" ? "config" : "executions"
  )
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState<SystemPageSize>(50)
  const [filter, setFilter] = React.useState<AutomationExecutionFilter>("all")
  const [history, setHistory] = React.useState<
    (AutomationExecutionPage & { filter: AutomationExecutionFilter }) | null
  >(null)
  const historyRequest = React.useRef(0)
  const [historyVersion, refreshHistory] = React.useReducer(
    (version: number) => version + 1,
    0
  )
  const detailRequest = React.useRef(0)
  const executeKey = React.useRef<string | null>(null)
  const pageCache = useResourcePage("automation", false)
  const [automation, setAutomation] = React.useState<Automation | null>(null)
  const offset = (page - 1) * pageSize
  const executions =
    history?.filter === filter &&
    history.offset === offset &&
    history.limit === pageSize
      ? history.items
      : []
  const [pickedExecution, setPickedExecution] = React.useState<{
    forUrl: string | null
    id: string | null
  } | null>(null)
  const [executionDetail, setExecutionDetail] =
    React.useState<AutomationExecutionDetail | null>(null)

  const requestedId =
    pickedExecution?.forUrl === urlExecutionId
      ? pickedExecution.id
      : urlExecutionId
  const selectedExecutionId =
    requestedId &&
    (filter === "all" || executions.some((item) => item.id === requestedId))
      ? requestedId
      : (executions[0]?.id ?? null)
  const visibleExecutionDetail =
    selectedExecutionId && executionDetail?.id === selectedExecutionId
      ? executionDetail
      : null

  const [isLoading, setIsLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [isActionBusy, setIsActionBusy] = React.useState(false)
  const { confirmDelete, deleteDialog } = useAutomationDelete(
    (id) => setIsActionBusy(Boolean(id)),
    refreshHistory
  )
  const [resolvingCallId, setResolvingCallId] = React.useState<string | null>(
    null
  )
  const [isSubmittingForm, setIsSubmittingForm] = React.useState(false)
  const [downloadingArtifactId, setDownloadingArtifactId] = React.useState<
    string | null
  >(null)

  const [editOpen, setEditOpen] = React.useState(false)
  const [secretDisclosure, setSecretDisclosure] =
    React.useState<WebhookSecretDisclosure | null>(null)

  React.useLayoutEffect(() => {
    if (!automation) return
    pageCache.update((page) => ({
      ...page,
      items: page.items.map((item) => item.id === automation.id ? automation : item),
    }))
  }, [automation, pageCache])

  const loadHeaderAndExecutions = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId || !automationId) {
      setIsLoading(false)
      return
    }
    const request = ++historyRequest.current
    setError(null)
    try {
      const [autoData, listData] = await Promise.all([
        getAutomation(token, selectedWorkspaceId, automationId),
        listAutomationExecutions(token, selectedWorkspaceId, automationId, {
          filter,
          limit: pageSize,
          offset,
        }),
      ])
      if (request !== historyRequest.current) return
      setAutomation(autoData)
      setHistory({ ...listData, filter })
      if (page > 1 && listData.total <= listData.offset) {
        setPage(Math.max(1, Math.ceil(listData.total / pageSize)))
      }
    } catch (nextError) {
      if (request !== historyRequest.current) return
      if (!canKeepSnapshot(nextError)) pageCache.clear()
      setError(getErrorMessage(nextError, t))
    } finally {
      if (request === historyRequest.current) setIsLoading(false)
    }
  }, [
    automationId,
    pageCache,
    selectedWorkspaceId,
    t,
    token,
    filter,
    offset,
    page,
    pageSize,
  ])

  const loadExecutionDetail = React.useCallback(
    async (executionId: string) => {
      if (!token || !selectedWorkspaceId || !automationId) return
      const request = ++detailRequest.current
      try {
        const detail = await getAutomationExecution(
          token,
          selectedWorkspaceId,
          automationId,
          executionId
        )
        if (request === detailRequest.current) setExecutionDetail(detail)
      } catch (nextError) {
        if (request === detailRequest.current)
          setError(getErrorMessage(nextError, t))
      }
    },
    [automationId, selectedWorkspaceId, t, token]
  )

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadHeaderAndExecutions()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadHeaderAndExecutions, messageCenter?.refreshVersion, historyVersion])

  React.useEffect(() => {
    if (!selectedExecutionId) {
      return
    }
    const timer = window.setTimeout(() => {
      void loadExecutionDetail(selectedExecutionId)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadExecutionDetail, messageCenter?.refreshVersion, selectedExecutionId])

  const hasActiveExecution = Boolean(
    automation?.has_active_execution ||
    (visibleExecutionDetail &&
      isAutomationExecutionActive(
        visibleExecutionDetail.dispatch_status,
        visibleExecutionDetail.run_status
      )) ||
    history?.items.some((item) =>
      isAutomationExecutionActive(item.dispatch_status, item.run_status)
    )
  )
  const disabledReason = manualExecutionDisabledReason(
    automation,
    t,
    hasActiveExecution
  )

  function changeHistory(
    nextFilter: AutomationExecutionFilter,
    nextPage: number,
    size = pageSize
  ) {
    if (nextFilter === filter && nextPage === page && size === pageSize) return
    historyRequest.current++
    detailRequest.current++
    setIsLoading(true)
    setFilter(nextFilter)
    setPage(nextPage)
    setPageSize(size)
    setPickedExecution({ forUrl: urlExecutionId, id: null })
    if (urlExecutionId) router.replace(`/app/automations/${automationId}`)
  }

  React.useEffect(() => {
    if (!hasActiveExecution) return
    let stopped = false
    async function poll() {
      await Promise.all([
        loadHeaderAndExecutions(),
        selectedExecutionId && loadExecutionDetail(selectedExecutionId),
      ])
      if (!stopped) timer = window.setTimeout(poll, 4000)
    }
    let timer = window.setTimeout(poll, 4000)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [
    loadExecutionDetail,
    loadHeaderAndExecutions,
    selectedExecutionId,
    hasActiveExecution,
  ])

  function selectExecution(executionId: string) {
    setPickedExecution({ forUrl: urlExecutionId, id: executionId })
    router.replace(`/app/automations/${automationId}?execution=${executionId}`)
  }

  async function handleDelete() {
    if (!automation || isActionBusy || hasActiveExecution) return
    if (!(await confirmDelete(automation))) return
    pageCache.update((page) => ({
      ...page,
      items: page.items.filter((item) => item.id !== automation.id),
      total: Math.max(0, page.total - 1),
    }))
    router.replace("/app/automations")
  }

  async function handlePauseResume() {
    if (!token || !selectedWorkspaceId || !automation || isActionBusy) return
    setIsActionBusy(true)
    try {
      const updated =
        automation.status === "paused"
          ? await resumeAutomation(token, selectedWorkspaceId, automation.id)
          : await pauseAutomation(token, selectedWorkspaceId, automation.id)
      setAutomation(updated)
      notify(
        "success",
        t(automation.status === "paused" ? "自动化已恢复" : "自动化已暂停")
      )
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setIsActionBusy(false)
    }
  }

  async function handleExecuteNow() {
    if (
      !token ||
      !selectedWorkspaceId ||
      !automation ||
      isActionBusy ||
      disabledReason
    )
      return
    setIsActionBusy(true)
    try {
      const created = await executeAutomationNow(
        token,
        selectedWorkspaceId,
        automation.id,
        (executeKey.current ??= createUuid())
      )
      executeKey.current = null
      setFilter("all")
      setPage(1)
      setExecutionDetail(created)
      setPickedExecution({ forUrl: urlExecutionId, id: created.id })
      setActiveTab("executions")
      router.replace(
        `/app/automations/${automation.id}?execution=${created.id}`
      )
      notify("success", t("已触发立即执行"))
      refreshHistory()
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setIsActionBusy(false)
    }
  }

  async function handleRotateSecret() {
    if (!token || !selectedWorkspaceId || !automation || isActionBusy) return
    const ok = await confirm({
      title: t("轮换密钥"),
      description: t("Webhook 密钥仅展示一次，请妥善保存。"),
      confirmLabel: t("确认"),
    })
    if (!ok) return
    setIsActionBusy(true)
    try {
      const rotated = await rotateAutomationWebhookSecret(
        token,
        selectedWorkspaceId,
        automation.id
      )
      setSecretDisclosure({
        name: automation.name,
        webhookUrl: rotated.webhook_url,
        secret: rotated.webhook_secret,
      })
      notify("success", t("Webhook密钥已轮换"))
      refreshHistory()
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setIsActionBusy(false)
    }
  }

  function applyExecutionUpdate(updated: AutomationExecutionDetail) {
    setExecutionDetail((current) =>
      current?.id === updated.id ? updated : current
    )
    refreshHistory()
  }

  async function handleCancelExecution() {
    if (
      !token ||
      !selectedWorkspaceId ||
      !automation ||
      !visibleExecutionDetail ||
      isActionBusy
    ) {
      return
    }
    setIsActionBusy(true)
    try {
      const updated = await cancelAutomationExecution(
        token,
        selectedWorkspaceId,
        automation.id,
        visibleExecutionDetail.id
      )
      applyExecutionUpdate(updated)
      notify("success", t("已取消本次运行"))
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setIsActionBusy(false)
    }
  }

  async function handleToolApproval(
    callId: string,
    decision: "approve" | "reject"
  ) {
    if (
      !token ||
      !selectedWorkspaceId ||
      !automation ||
      !visibleExecutionDetail ||
      !visibleExecutionDetail.run_id
    ) {
      return
    }
    setResolvingCallId(`${visibleExecutionDetail.run_id}:${callId}`)
    try {
      const updated = await approveAutomationToolCall(
        token,
        selectedWorkspaceId,
        automation.id,
        visibleExecutionDetail.id,
        callId,
        decision === "approve"
      )
      applyExecutionUpdate(updated)
      notify("success", t(decision === "approve" ? "批准执行" : "拒绝执行"))
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setResolvingCallId(null)
    }
  }

  async function handleWorkflowFormSubmit(data: Record<string, unknown>) {
    if (
      !token ||
      !selectedWorkspaceId ||
      !automation ||
      !visibleExecutionDetail?.workflow_run?.pending_form
    ) {
      return
    }
    setIsSubmittingForm(true)
    try {
      const updated = await submitAutomationWorkflowForm(
        token,
        selectedWorkspaceId,
        automation.id,
        visibleExecutionDetail.id,
        {
          runtime_node_id:
            visibleExecutionDetail.workflow_run.pending_form.runtime_node_id,
          data,
        }
      )
      applyExecutionUpdate(updated)
      notify("success", t("提交表单继续"))
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setIsSubmittingForm(false)
    }
  }

  async function handleDownloadArtifact(artifact: AutomationArtifactLink) {
    if (!token || downloadingArtifactId) return
    setDownloadingArtifactId(artifact.artifact_id)
    try {
      const response = await fetchApi(artifact.download_url, { token })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = objectUrl
      anchor.download = artifact.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(objectUrl)
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setDownloadingArtifactId(null)
    }
  }

  if (!selectedWorkspaceId) return <NoWorkspace />
  if (!automation && isLoading) return <DetailLoading />

  const isLoadingDetail =
    selectedExecutionId && !visibleExecutionDetail && !error

  return (
    <div className="flex min-h-full flex-col lg:h-[calc(100svh-3.5rem-var(--theme-page-padding)-1.5rem-1px)] lg:min-h-0">
      {isLoading || isLoadingDetail ? <TopLoadingBar /> : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-(--theme-page-gap)">
        <AutomationDetailHeader
          automation={automation}
          activeTab={activeTab}
          totalExecutions={history?.counts?.all ?? history?.total ?? 0}
          needsActionCount={history?.counts?.needs_action ?? 0}
          disabledReason={disabledReason}
          hasActiveExecution={hasActiveExecution}
          locale={locale}
          isBusy={isActionBusy}
          onTabChange={setActiveTab}
          onRefresh={() => {
            void loadHeaderAndExecutions()
            if (selectedExecutionId) {
              void loadExecutionDetail(selectedExecutionId)
            }
          }}
          onEdit={() => setEditOpen(true)}
          onDelete={() => void handleDelete()}
          onTogglePause={() => void handlePauseResume()}
          onExecuteNow={() => void handleExecuteNow()}
          t={t}
        />

        {error ? (
          <div
            role="alert"
            className="shrink-0 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            {error}
          </div>
        ) : null}

        {activeTab === "executions" ? (
          <div
            id="automation-panel"
            role="tabpanel"
            aria-label={t("执行记录")}
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs lg:flex-row"
          >
            <AutomationExecutionList
              executions={executions}
              loading={isLoading}
              filter={filter}
              counts={history?.counts}
              onFilterChange={(value) => changeHistory(value, 1)}
              selectedExecutionId={selectedExecutionId}
              page={page}
              pageSize={pageSize}
              total={history?.counts?.[filter] ?? history?.total ?? 0}
              locale={locale}
              onSelectExecution={selectExecution}
              onPageChange={(value) => changeHistory(filter, value)}
              onPageSizeChange={(size) => changeHistory(filter, 1, size)}
              t={t}
            />

            <AutomationExecutionInspector
              key={visibleExecutionDetail?.id ?? "empty"}
              automationId={automationId}
              personal={Boolean(automation?.is_personal_mailbox)}
              detail={visibleExecutionDetail}
              loading={isLoading || Boolean(isLoadingDetail)}
              locale={locale}
              isActionBusy={isActionBusy}
              resolvingCallId={resolvingCallId}
              isSubmittingForm={isSubmittingForm}
              downloadingArtifactId={downloadingArtifactId}
              onCancelExecution={() => void handleCancelExecution()}
              onToolApproval={(callId, decision) =>
                void handleToolApproval(callId, decision)
              }
              onWorkflowFormSubmit={handleWorkflowFormSubmit}
              onDownloadArtifact={(artifact) =>
                void handleDownloadArtifact(artifact)
              }
              t={t}
            />
          </div>
        ) : (
          <div
            id="automation-panel"
            role="tabpanel"
            aria-label={t("配置与接入")}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2"
          >
            {automation ? (
              <AutomationConfigPanel
                automation={automation}
                locale={locale}
                isActionBusy={isActionBusy}
                onEdit={() => setEditOpen(true)}
                onRotateSecret={() => void handleRotateSecret()}
                t={t}
              />
            ) : null}
          </div>
        )}
      </div>

      {automation ? (
        <AutomationFormDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          automation={automation}
          onSaved={(saved) => {
            if (!("webhook_secret" in saved)) setAutomation(saved)
            if ("webhook_secret" in saved && saved.webhook_secret) {
              setSecretDisclosure({
                name: saved.name,
                webhookUrl: saved.webhook_url,
                secret: saved.webhook_secret,
              })
            }
            refreshHistory()
          }}
        />
      ) : null}
      <WebhookSecretDialog
        disclosure={secretDisclosure}
        onClose={() => setSecretDisclosure(null)}
        t={t}
      />
      {confirmDialog}
      {deleteDialog}
    </div>
  )
}
