"use client"

import * as React from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { PlusIcon, RefreshCwIcon } from "lucide-react"

import { AutomationCard } from "@/components/automations/automation-card"
import { AutomationIcon } from "@/components/automations/automation-icon"
import {
  manualExecutionDisabledReason,
  WebhookSecretDialog,
  type WebhookSecretDisclosure,
} from "@/components/automations/automation-badges"
import {
  useAutomationDelete,
} from "@/components/automations/automation-delete"
import { AutomationFormDialog } from "@/components/automations/automation-form-dialog"
import {
  SystemPagination,
  type SystemPageSize,
} from "@/components/system/pagination-footer"
import { canKeepSnapshot, useResourcePage } from "@/components/resource-folders/resource-page-cache"
import { PageLoading } from "@/components/app/page-loading"
import { TopLoadingBar } from "@/components/app/top-progress"
import { Button } from "@/components/ui/button"
import { resourceCardGridClass } from "@/components/ui/resource-card"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalMessageCenter } from "@/contexts/message-center-context"
import { NoWorkspace } from "@/components/app/no-workspace"
import { useSession } from "@/contexts/session-context"
import {
  executeAutomationNow,
  listAutomations,
  pauseAutomation,
  resumeAutomation,
  type Automation,
  type AutomationCreateResponse,
} from "@/lib/api/automations"
import { getErrorMessage } from "@/lib/errors"
import { createUuid } from "@/lib/uuid"

export function AutomationsPage() {
  const { selectedWorkspaceId } = useSession()
  return <AutomationsWorkspace key={selectedWorkspaceId ?? "none"} />
}

function AutomationsWorkspace() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const { t } = useLanguage()
  const messageCenter = useOptionalMessageCenter()

  const pageCache = useResourcePage("automation")
  const cached = pageCache.initial
  const [page, setPage] = React.useState(cached?.page ?? 1)
  const [pageSize, setPageSize] = React.useState<SystemPageSize>(cached?.pageSize ?? 50)
  const [total, setTotal] = React.useState(cached?.total ?? 0)
  const executeKeys = React.useRef<Record<string, string>>({})
  const [items, setItems] = React.useState<Automation[]>(cached?.items ?? [])
  const [isLoading, setIsLoading] = React.useState(!cached)
  const [error, setError] = React.useState<string | null>(null)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const listRequest = React.useRef(0)
  const [listVersion, refreshList] = React.useReducer(
    (version: number) => version + 1,
    0
  )
  const { confirmDelete, deleteDialog } = useAutomationDelete(
    setBusyId,
    refreshList
  )

  const createParam = searchParams.get("create")
  const appIdParam = searchParams.get("app_id")
  const urlCreateKey = createParam === "1" ? `create:${appIdParam ?? ""}` : null

  const [manualDialogOpen, setManualDialogOpen] = React.useState(false)
  const [dismissedUrlCreateKey, setDismissedUrlCreateKey] = React.useState<
    string | null
  >(null)
  const [editingAutomation, setEditingAutomation] =
    React.useState<Automation | null>(null)
  const [secretDisclosure, setSecretDisclosure] =
    React.useState<WebhookSecretDisclosure | null>(null)

  const urlDialogActive =
    Boolean(urlCreateKey) && dismissedUrlCreateKey !== urlCreateKey
  const dialogOpen = manualDialogOpen || urlDialogActive
  const effectiveInitialAppId = manualDialogOpen ? null : appIdParam

  const [loadedPage, setLoadedPage] = React.useState(cached ? { page, pageSize } : null)
  React.useLayoutEffect(() => {
    if (loadedPage?.page === page && loadedPage.pageSize === pageSize && !error) {
      pageCache.save({ items, total, page, pageSize })
    }
  })

  const loadAutomations = React.useCallback(async (background = false) => {
    if (!token || !selectedWorkspaceId) {
      setItems([])
      setIsLoading(false)
      return
    }
    const request = ++listRequest.current
    const previous = pageCache.read()
    setIsLoading(!background || previous?.page !== page || previous.pageSize !== pageSize)
    setError(null)
    try {
      const response = await listAutomations(token, selectedWorkspaceId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
      })
      if (request !== listRequest.current) return
      if (previous && previous.items !== pageCache.read()?.items) return
      setLoadedPage({ page, pageSize })
      setItems(response.items)
      setTotal(response.total)
      if (page > 1 && response.total <= (page - 1) * pageSize) {
        setPage(Math.max(1, Math.ceil(response.total / pageSize)))
      }
    } catch (nextError) {
      if (request !== listRequest.current) return
      if (!canKeepSnapshot(nextError)) {
        pageCache.clear()
        setItems([])
        setTotal(0)
        setLoadedPage(null)
      }
      setError(getErrorMessage(nextError, t))
    } finally {
      if (request === listRequest.current) setIsLoading(false)
    }
  }, [pageCache, selectedWorkspaceId, t, token, page, pageSize])

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAutomations(true)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      listRequest.current += 1
    }
  }, [loadAutomations, messageCenter?.refreshVersion, listVersion])

  async function handleDelete(item: Automation) {
    if (busyId || !(await confirmDelete(item))) return
    listRequest.current += 1
    setItems((current) => current.filter((entry) => entry.id !== item.id))
    setTotal((current) => Math.max(0, current - 1))
    refreshList()
  }

  function openForm(automation: Automation | null) {
    setEditingAutomation(automation)
    setManualDialogOpen(true)
  }

  function handleDialogOpenChange(nextOpen: boolean) {
    setManualDialogOpen(nextOpen)
    if (!nextOpen) {
      setEditingAutomation(null)
      if (urlCreateKey) {
        setDismissedUrlCreateKey(urlCreateKey)
        router.replace("/app/automations")
      }
    }
  }

  function handleSaved(saved: AutomationCreateResponse | Automation) {
    if ("webhook_secret" in saved && saved.webhook_secret) {
      setSecretDisclosure({
        name: saved.name,
        webhookUrl: saved.webhook_url,
        secret: saved.webhook_secret,
      })
    }
    if (!("webhook_secret" in saved)) {
      setItems((current) => current.map((item) => item.id === saved.id ? saved : item))
    }
    refreshList()
  }

  async function handleToggleStatus(item: Automation) {
    if (!token || !selectedWorkspaceId || busyId) return
    setBusyId(item.id)
    try {
      const updated =
        item.status === "paused"
          ? await resumeAutomation(token, selectedWorkspaceId, item.id)
          : await pauseAutomation(token, selectedWorkspaceId, item.id)
      setItems((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry))
      )
      notify(
        "success",
        t(item.status === "paused" ? "自动化已恢复" : "自动化已暂停")
      )
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setBusyId(null)
    }
  }

  async function handleExecuteNow(item: Automation) {
    if (
      !token ||
      !selectedWorkspaceId ||
      busyId ||
      manualExecutionDisabledReason(item, t)
    )
      return
    setBusyId(item.id)
    try {
      const execution = await executeAutomationNow(
        token,
        selectedWorkspaceId,
        item.id,
        (executeKeys.current[item.id] ??= createUuid())
      )
      delete executeKeys.current[item.id]
      notify("success", t("已触发立即执行"))
      router.push(`/app/automations/${item.id}?execution=${execution.id}`)
    } catch (nextError) {
      notify("error", getErrorMessage(nextError, t))
    } finally {
      setBusyId(null)
    }
  }

  if (!selectedWorkspaceId) return <NoWorkspace />

  const createButton = (
    <Button
      type="button"
      disabled={!selectedWorkspaceId}
      onClick={() => openForm(null)}
    >
      <PlusIcon data-icon="inline-start" />
      {t("创建自动化")}
    </Button>
  )

  return (
    <>
      {isLoading && items.length > 0 ? <TopLoadingBar /> : null}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{t("自动化")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t("管理定时触发与 Webhook 事件驱动的后台运行任务。")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("刷新")}
            title={t("刷新")}
            onClick={() => void loadAutomations()}
            disabled={isLoading}
          >
            <RefreshCwIcon
              className={isLoading ? "motion-safe:animate-spin" : undefined}
            />
          </Button>
          {createButton}
        </div>
      </header>

      <div aria-busy={isLoading} className="flex min-w-0 flex-col gap-4">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm [overflow-wrap:anywhere] text-destructive"
          >
            {error}
          </div>
        ) : null}

        {items.length > 0 ? (
          <div className={resourceCardGridClass}>
            {items.map((item) => (
              <AutomationCard
                key={item.id}
                automation={item}
                busy={busyId === item.id}
                deleteBusy={Boolean(busyId)}
                onExecute={() => void handleExecuteNow(item)}
                onToggle={() => void handleToggleStatus(item)}
                onEdit={() => openForm(item)}
                onDelete={() => void handleDelete(item)}
              />
            ))}
          </div>
        ) : isLoading ? (
          <PageLoading />
        ) : !error ? (
          <div className="mx-auto flex min-h-[320px] max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
            <span className="flex size-14 items-center justify-center rounded-lg bg-muted">
              <AutomationIcon className="size-5 text-muted-foreground" />
            </span>
            <div className="flex flex-col gap-2">
              <h2 className="text-base font-semibold">{t("暂无自动化")}</h2>
              <p className="text-sm leading-6 text-muted-foreground">
                {t(
                  "为已发布的应用或自己的邮箱 Agent 设置定时任务。发布到工作空间的应用还支持 Webhook。"
                )}
              </p>
            </div>
          </div>
        ) : null}
        <SystemPagination
          page={page}
          pageSize={pageSize}
          itemCount={items.length}
          total={total}
          hasNext={page * pageSize < total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
        />
      </div>

      {deleteDialog}
      <AutomationFormDialog
        open={dialogOpen}
        onOpenChange={handleDialogOpenChange}
        automation={editingAutomation}
        initialAppId={effectiveInitialAppId}
        onSaved={handleSaved}
      />
      <WebhookSecretDialog
        disclosure={secretDisclosure}
        onClose={() => setSecretDisclosure(null)}
        t={t}
      />
    </>
  )
}
