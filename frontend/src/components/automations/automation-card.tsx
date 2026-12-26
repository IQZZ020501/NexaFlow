"use client"

import Link from "next/link"
import { PauseIcon, PencilIcon, PlayIcon } from "lucide-react"

import {
  AutomationStatusBadge,
  automationVersionLabel,
  ExecutionRunStatusBadge,
  formatScheduleSummary,
  manualExecutionDisabledReason,
  triggerTypeLabelKey,
} from "@/components/automations/automation-badges"
import { AutomationDeleteButton } from "@/components/automations/automation-delete"
import { AutomationIcon } from "@/components/automations/automation-icon"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import {
  ResourceCard,
  ResourceCardActions,
  ResourceCardFooter,
  ResourceCardHeader,
  ResourceCardIcon,
  ResourceCardMeta,
  ResourceCardTitle,
} from "@/components/ui/resource-card"
import { useLanguage } from "@/contexts/language-provider"
import { languageLocales } from "@/i18n"
import type { Automation } from "@/lib/api/automations"
import { formatDateTime } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"

function RunTime({ value, locale }: { value: string; locale: string }) {
  return (
    <time
      dateTime={value}
      title={formatDateTime(value, locale)}
      className="tabular-nums"
    >
      {formatDateTime(value, locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })}
    </time>
  )
}

export function AutomationCard({
  automation,
  busy,
  deleteBusy,
  onExecute,
  onToggle,
  onEdit,
  onDelete,
}: {
  automation: Automation
  busy: boolean
  deleteBusy: boolean
  onExecute: () => void
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const { language, t } = useLanguage()
  const locale = languageLocales[language]
  const href = `/app/automations/${automation.id}`
  const titleId = `automation-title-${automation.id}`
  const appType = t(
    automation.target_app_type === "workflow" ? "工作流" : "Agent"
  )
  const appLabel =
    automation.target_app_type === "agent" && !automation.is_personal_mailbox
      ? `${appType} · ${automation.target_app_name}`
      : `${appType} · ${automation.target_app_name} ${automationVersionLabel(automation, t)}`
  const webhook = automation.trigger_type === "webhook"
  const paused = automation.status === "paused"
  const nextRun =
    automation.status === "active" &&
    !webhook &&
    !automation.publication_scope_changed
      ? automation.next_run_at
      : null
  const latest = automation.latest_execution
  const disabledReason = manualExecutionDisabledReason(automation, t)

  return (
    <ResourceCard
      as="article"
      aria-labelledby={titleId}
      className="relative hover:border-primary/50 hover:bg-muted/30"
    >
      <Link
        href={href}
        aria-labelledby={titleId}
        aria-description={t("查看执行详情")}
        className="outline-none before:absolute before:inset-0 before:rounded-xl focus-visible:before:ring-2 focus-visible:before:ring-ring"
      >
        <ResourceCardHeader className="relative">
          <ResourceCardIcon tone="violet">
            <AutomationIcon className="size-5" />
          </ResourceCardIcon>
          <div className="min-w-0 flex-1">
            <ResourceCardTitle id={titleId} title={automation.name}>
              {automation.name}
            </ResourceCardTitle>
            <ResourceCardMeta title={appLabel}>{appLabel}</ResourceCardMeta>
          </div>
          <AutomationStatusBadge status={automation.status} t={t} />
        </ResourceCardHeader>
        {automation.description ? (
          <p
            className="relative mt-2 line-clamp-2 text-sm [overflow-wrap:anywhere] text-muted-foreground"
            title={automation.description}
          >
            {automation.description}
          </p>
        ) : null}
      </Link>

      <dl className="mt-auto grid gap-2 pt-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <dt className="text-muted-foreground">
            {t(nextRun ? "下次执行时间" : "触发方式")}
          </dt>
          <dd className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-right">
            {nextRun ? (
              <>
                <span className="text-muted-foreground">
                  {t(triggerTypeLabelKey(automation.trigger_type))}
                </span>
                <RunTime value={nextRun} locale={locale} />
              </>
            ) : (
              formatScheduleSummary(automation, locale, t)
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <dt className="text-muted-foreground">{t("最近结果")}</dt>
          <dd className="ml-auto min-w-0">
            {latest ? (
              <Link
                href={`${href}?execution=${latest.id}`}
                className="relative flex flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ExecutionRunStatusBadge
                  runStatus={latest.run_status}
                  dispatchStatus={latest.dispatch_status}
                  t={t}
                />
                <RunTime value={latest.received_at} locale={locale} />
              </Link>
            ) : (
              <span className="text-muted-foreground">{t("暂无执行记录")}</span>
            )}
          </dd>
        </div>
      </dl>
      {automation.publication_scope_changed ? (
        <p className="mt-2 text-xs text-destructive">{disabledReason}</p>
      ) : null}
      {latest?.skip_reason ? (
        <p className="mt-2 text-xs [overflow-wrap:anywhere] text-muted-foreground">
          {getErrorMessage(new Error(latest.skip_reason), t)}
        </p>
      ) : null}

      <ResourceCardFooter className="relative mt-0 flex-wrap items-center gap-2">
        <ResourceCardActions>
          <DisabledButtonHint reason={disabledReason}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || Boolean(disabledReason)}
              aria-description={disabledReason}
              onClick={onExecute}
            >
              <PlayIcon data-icon="inline-start" />
              {t("立即执行")}
            </Button>
          </DisabledButtonHint>
          {automation.status !== "completed" ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={
                busy || (paused && automation.publication_scope_changed)
              }
              onClick={onToggle}
            >
              {paused ? <PlayIcon /> : <PauseIcon />}
              {t(paused ? "恢复运行" : "暂停")}
            </Button>
          ) : null}
        </ResourceCardActions>
        <ResourceCardActions className="ml-auto text-muted-foreground">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("编辑")}
            title={t("编辑")}
            disabled={busy || automation.publication_scope_changed}
            onClick={onEdit}
          >
            <PencilIcon />
          </Button>
          <AutomationDeleteButton
            busy={deleteBusy}
            hasActiveExecution={automation.has_active_execution}
            onDelete={onDelete}
          />
        </ResourceCardActions>
      </ResourceCardFooter>
    </ResourceCard>
  )
}
