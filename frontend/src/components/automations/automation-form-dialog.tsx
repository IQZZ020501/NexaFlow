"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { AgentApprovalModeMenu } from "@/components/agents/agent-approval-mode-menu"
import { DateTimeField } from "@/components/app/date-time-field"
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
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { TranslationKey } from "@/i18n"
import { getAgent, listAllAgents, type Agent } from "@/lib/api/agents"
import {
  createAutomation,
  updateAutomation,
  type Automation,
  type AutomationApprovalMode,
  type AutomationCreateResponse,
  type AutomationNotificationPreferences,
  type AutomationTriggerConfig,
  type AutomationTriggerType,
} from "@/lib/api/automations"
import { appDateTimeInputToIso, toAppDateTimeInput } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"

const textAreaClass =
  "min-w-0 resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"

const WEEKDAY_KEYS: Array<{ value: number; labelKey: TranslationKey }> = [
  { value: 1, labelKey: "周一" },
  { value: 2, labelKey: "周二" },
  { value: 3, labelKey: "周三" },
  { value: 4, labelKey: "周四" },
  { value: 5, labelKey: "周五" },
  { value: 6, labelKey: "周六" },
  { value: 7, labelKey: "周日" },
]

const NOTIFICATION_FIELDS: Array<{
  key: keyof AutomationNotificationPreferences
  labelKey: TranslationKey
}> = [
  { key: "on_succeeded", labelKey: "成功时通知" },
  { key: "on_failed", labelKey: "失败时通知" },
  { key: "on_cancelled", labelKey: "取消时通知" },
  { key: "on_awaiting_approval", labelKey: "待审批时通知" },
  { key: "on_awaiting_input", labelKey: "待填表单时通知" },
]

function defaultNotifications(): AutomationNotificationPreferences {
  return {
    on_succeeded: true,
    on_failed: true,
    on_cancelled: true,
    on_awaiting_approval: true,
    on_awaiting_input: true,
  }
}

function defaultOnceDateTimeInput() {
  return toAppDateTimeInput(new Date(Date.now() + 30 * 60 * 1000).toISOString())
}

function formatHourMinute(hour?: number, minute?: number) {
  const safeHour = String(Math.min(23, Math.max(0, hour ?? 9))).padStart(2, "0")
  const safeMinute = String(Math.min(59, Math.max(0, minute ?? 0))).padStart(
    2,
    "0"
  )
  return `${safeHour}:${safeMinute}`
}

function parseHourMinute(value: string) {
  const [hRaw, mRaw] = value.split(":")
  const hour = Number(hRaw)
  const minute = Number(mRaw)
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null
  }
  return { hour, minute }
}

export function AutomationFormDialog({
  open,
  onOpenChange,
  automation,
  initialAppId,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  automation?: Automation | null
  initialAppId?: string | null
  onSaved: (saved: AutomationCreateResponse | Automation) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <AutomationFormDialogBody
          key={`${automation?.id ?? "new"}:${initialAppId ?? ""}`}
          onOpenChange={onOpenChange}
          automation={automation}
          initialAppId={initialAppId}
          onSaved={onSaved}
        />
      ) : null}
    </Dialog>
  )
}

function AutomationFormDialogBody({
  onOpenChange,
  automation,
  initialAppId,
  onSaved,
}: {
  onOpenChange: (open: boolean) => void
  automation?: Automation | null
  initialAppId?: string | null
  onSaved: (saved: AutomationCreateResponse | Automation) => void
}) {
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const { t } = useLanguage()
  const isEditing = Boolean(automation)
  const showAppPicker = !isEditing && !initialAppId

  const [apps, setApps] = React.useState<Agent[]>([])
  const [isLoadingApps, setIsLoadingApps] = React.useState(!isEditing)
  const [isSubmitting, setIsSubmitting] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)

  const [name, setName] = React.useState(automation?.name ?? "")
  const [description, setDescription] = React.useState(
    automation?.description ?? ""
  )
  const [targetAppId, setTargetAppId] = React.useState(initialAppId ?? "")
  const [approvalMode, setApprovalMode] =
    React.useState<AutomationApprovalMode>(
      automation?.approval_mode ?? "ask_risky"
    )
  const [trigger, setTriggerType] = React.useState<AutomationTriggerType>(
    automation?.trigger_type ?? "daily"
  )
  const target = apps.find((app) => app.id === targetAppId)
  const personal = automation
    ? automation.is_personal_mailbox
    : !target?.published && target?.is_personal_mailbox
  const personalIntegrations = automation
    ? automation.has_personal_integrations
    : target?.has_published_integrations
  const privateAgent = (automation ?? target)?.publication_scope === "private"
  const scheduleOnly = personal || privateAgent || personalIntegrations
  const triggerType = scheduleOnly && trigger === "webhook" ? "daily" : trigger
  const [onceRunAt, setOnceRunAt] = React.useState(() =>
    automation?.trigger_config.run_at
      ? toAppDateTimeInput(automation.trigger_config.run_at)
      : defaultOnceDateTimeInput()
  )
  const [dailyTime, setDailyTime] = React.useState(() =>
    automation
      ? formatHourMinute(
          automation.trigger_config.hour,
          automation.trigger_config.minute
        )
      : "09:00"
  )
  const [weekdays, setWeekdays] = React.useState<number[]>(() =>
    automation?.trigger_config.weekdays?.length
      ? automation.trigger_config.weekdays
      : [1, 3, 5]
  )
  const [maxPending, setMaxPending] = React.useState(
    String(automation?.trigger_config.max_pending ?? 20)
  )
  const [inputText, setInputText] = React.useState(
    automation?.input_config.text ?? ""
  )
  const [webhookInputPath, setWebhookInputPath] = React.useState(
    automation?.input_config.webhook_input_path ?? ""
  )
  const [webhookPromptTemplate, setWebhookPromptTemplate] = React.useState(
    automation?.input_config.webhook_prompt_template ?? ""
  )
  const [notifications, setNotifications] =
    React.useState<AutomationNotificationPreferences>(() =>
      automation
        ? { ...automation.notification_config }
        : defaultNotifications()
    )

  React.useEffect(() => {
    if (!token || !selectedWorkspaceId || isEditing) return
    let active = true
    const timer = window.setTimeout(() => {
      setIsLoadingApps(true)
      const choices = initialAppId
        ? getAgent(
            token,
            selectedWorkspaceId,
            encodeURIComponent(initialAppId)
          ).then((app) => [app])
        : listAllAgents(token, selectedWorkspaceId)
      void choices
        .then((items) => {
          if (!active) return
          const available = items.filter(
            (item) =>
              item.status === "active" &&
              (item.published
                ? item.publication_scope !== "private" || item.can_edit
                : item.is_personal_mailbox && item.can_edit)
          )
          setApps(available)
          setTargetAppId((current) =>
            initialAppId || available.some((item) => item.id === current)
              ? current
              : (available.find((item) => item.published)?.id ??
                available[0]?.id ??
                "")
          )
          if (initialAppId && !available.length)
            setFormError(t("请选择目标应用"))
        })
        .catch((error) => {
          if (!active) return
          setFormError(getErrorMessage(error, t))
        })
        .finally(() => {
          if (active) setIsLoadingApps(false)
        })
    }, 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [selectedWorkspaceId, isEditing, initialAppId, t, token])

  function toggleWeekday(day: number) {
    setWeekdays((current) =>
      current.includes(day)
        ? current.filter((item) => item !== day)
        : [...current, day].sort((a, b) => a - b)
    )
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token || !selectedWorkspaceId || isSubmitting) return

    const trimmedName = name.trim()
    if (!trimmedName) {
      setFormError(t("自动化名称不能为空"))
      return
    }
    if (!automation && (!target || isLoadingApps)) {
      setFormError(t("请选择目标应用"))
      return
    }

    let triggerConfig: AutomationTriggerConfig
    if (triggerType === "once") {
      const isoRunAt = appDateTimeInputToIso(onceRunAt)
      if (!isoRunAt) {
        setFormError(t("请设置正确的执行时间"))
        return
      }
      triggerConfig = { run_at: isoRunAt, timezone: "Asia/Shanghai" }
    } else if (triggerType === "daily") {
      const parsed = parseHourMinute(dailyTime)
      if (!parsed) {
        setFormError(t("请设置正确的执行时间"))
        return
      }
      triggerConfig = { ...parsed, timezone: "Asia/Shanghai" }
    } else if (triggerType === "weekly") {
      const parsed = parseHourMinute(dailyTime)
      if (!parsed) {
        setFormError(t("请设置正确的执行时间"))
        return
      }
      if (!weekdays.length) {
        setFormError(t("请至少选择一个星期"))
        return
      }
      triggerConfig = { ...parsed, weekdays, timezone: "Asia/Shanghai" }
    } else {
      const parsedPending = Number(maxPending)
      triggerConfig = {
        max_pending:
          Number.isInteger(parsedPending) && parsedPending >= 1
            ? Math.min(100, parsedPending)
            : 10,
      }
    }

    const inputConfig = {
      ...(automation?.input_config ?? { mode: "text" as const }),
      text: inputText,
      webhook_input_path:
        triggerType === "webhook" && webhookInputPath.trim()
          ? webhookInputPath.trim()
          : null,
      webhook_prompt_template:
        triggerType === "webhook" && webhookPromptTemplate.trim()
          ? webhookPromptTemplate.trim()
          : null,
    }

    const payload = {
      name: trimmedName,
      description: description.trim(),
      approval_mode: approvalMode,
      trigger_type: triggerType,
      trigger_config: triggerConfig,
      input_config: inputConfig,
      notification_config: notifications,
    }

    setFormError(null)
    setIsSubmitting(true)
    try {
      const result = automation
        ? await updateAutomation(
            token,
            selectedWorkspaceId,
            automation.id,
            payload
          )
        : await createAutomation(token, selectedWorkspaceId, {
            ...payload,
            target_app_id: targetAppId,
          })
      notify("success", t(automation ? "自动化已更新" : "自动化已创建"))
      onOpenChange(false)
      onSaved(result)
    } catch (error) {
      setFormError(getErrorMessage(error, t))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <DialogContent className="grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-xl p-0 sm:max-w-2xl">
      <DialogHeader className="border-b px-4 py-4 sm:px-6">
        <DialogTitle>{t(isEditing ? "编辑自动化" : "创建自动化")}</DialogTitle>
        <DialogDescription className="text-xs leading-5">
          {personal
            ? t(
                "个人邮箱任务使用创建时的 Agent 快照，仅本人可用。发送邮件或更改邮箱内容需逐次确认。"
              )
            : personalIntegrations
              ? t(
                  isEditing
                    ? "使用个人集成的 Agent 不支持 Webhook，请改用定时触发。"
                    : "请先在已发布的 Agent 对话中授权任务所需的个人集成。"
                )
              : privateAgent
                ? t("私有 Agent 仅可由本人设置定时任务，不支持 Webhook。")
                : t("管理定时触发与 Webhook 事件驱动的后台运行任务。")}
        </DialogDescription>
      </DialogHeader>

      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <FieldGroup className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:px-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="automation-name">{t("名称")}</FieldLabel>
              <Input
                id="automation-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                required
              />
            </Field>
            <Field>
              <FieldLabel>{t("请求批准")}</FieldLabel>
              <AgentApprovalModeMenu
                value={approvalMode}
                onChange={setApprovalMode}
                t={t}
              />
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="automation-description">
              {t("描述")}
            </FieldLabel>
            <Input
              id="automation-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={500}
            />
          </Field>

          {showAppPicker ? (
            <Field>
              <FieldLabel htmlFor="automation-target-app">
                {t("目标应用")}
              </FieldLabel>
              <FilterDropdown
                id="automation-target-app"
                className="h-(--theme-control-large-height) border-input shadow-xs dark:bg-input/30"
                ariaLabel={t("选择目标应用")}
                value={targetAppId}
                disabled={isLoadingApps || !apps.length}
                options={
                  apps.length
                    ? apps.map((app) => ({
                        value: app.id,
                        label: !app.published && app.is_personal_mailbox
                          ? t("{name}（个人邮箱）", { name: app.name })
                          : app.publication_scope === "private"
                            ? t("{name}（私有）", { name: app.name })
                            : `${app.name} (${t(app.app_type === "workflow" ? "工作流" : "Agent")})`,
                      }))
                    : [{ value: "", label: t("选择目标应用") }]
                }
                onChange={setTargetAppId}
              />
              <FieldDescription className="text-xs leading-5">
                {t("可选择已发布的应用，或已绑定个人邮箱的自有 Agent 草稿。")}
              </FieldDescription>
            </Field>
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("触发方式")}</FieldLabel>
              <FilterDropdown
                ariaLabel={t("触发方式")}
                className="h-(--theme-control-large-height) border-input shadow-xs dark:bg-input/30"
                value={triggerType}
                options={[
                  { value: "once", label: t("单次定时") },
                  { value: "daily", label: t("每天定时") },
                  { value: "weekly", label: t("每周定时") },
                  ...(scheduleOnly
                    ? []
                    : [{ value: "webhook", label: t("Webhook事件") }]),
                ]}
                onChange={(value) =>
                  setTriggerType(value as AutomationTriggerType)
                }
              />
            </Field>

            {triggerType === "once" ? (
              <DateTimeField
                id="automation-once-at"
                label={t("执行时间")}
                value={onceRunAt}
                onChange={setOnceRunAt}
                clearable={false}
              />
            ) : triggerType === "webhook" ? (
              <Field>
                <FieldLabel htmlFor="automation-max-pending">
                  {t("最大排队数")}
                </FieldLabel>
                <Input
                  id="automation-max-pending"
                  type="number"
                  min={1}
                  max={100}
                  value={maxPending}
                  onChange={(event) => setMaxPending(event.target.value)}
                />
              </Field>
            ) : (
              <Field>
                <FieldLabel htmlFor="automation-daily-time">
                  {t("触发时刻")}
                </FieldLabel>
                <Input
                  id="automation-daily-time"
                  type="text"
                  inputMode="numeric"
                  placeholder="HH:mm"
                  maxLength={5}
                  value={dailyTime}
                  onChange={(event) => setDailyTime(event.target.value)}
                />
              </Field>
            )}
          </div>

          {triggerType === "weekly" ? (
            <Field>
              <FieldLabel>{t("执行星期")}</FieldLabel>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_KEYS.map((day) => {
                  const selected = weekdays.includes(day.value)
                  return (
                    <Button
                      key={day.value}
                      type="button"
                      size="xs"
                      variant={selected ? "default" : "outline"}
                      aria-pressed={selected}
                      onClick={() => toggleWeekday(day.value)}
                    >
                      {t(day.labelKey)}
                    </Button>
                  )
                })}
              </div>
            </Field>
          ) : null}

          {triggerType !== "webhook" ? (
            <p className="text-xs text-muted-foreground">
              {t("所有定时时间均按北京时间 (Asia/Shanghai) 计算。")}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-3">
            <Field>
              <FieldLabel htmlFor="automation-input-text">
                {t("任务提示词")}
              </FieldLabel>
              <textarea
                id="automation-input-text"
                rows={3}
                value={inputText}
                onChange={(event) => setInputText(event.target.value)}
                className={textAreaClass}
              />
            </Field>

            {triggerType === "webhook" ? (
              <div className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3">
                <Field>
                  <FieldLabel htmlFor="automation-webhook-path">
                    {t("Webhook 提取路径（可选）")}
                  </FieldLabel>
                  <Input
                    id="automation-webhook-path"
                    placeholder="data.payload"
                    value={webhookInputPath}
                    onChange={(event) =>
                      setWebhookInputPath(event.target.value)
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="automation-webhook-template">
                    {t("Webhook 提示词模板（可选）")}
                  </FieldLabel>
                  <textarea
                    id="automation-webhook-template"
                    rows={2}
                    value={webhookPromptTemplate}
                    onChange={(event) =>
                      setWebhookPromptTemplate(event.target.value)
                    }
                    className={textAreaClass}
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "外部 Webhook 数据仅会注入任务输入，不会修改目标应用、模型或权限配置。"
                  )}
                </p>
              </div>
            ) : null}
          </div>

          <Field>
            <FieldLabel>{t("通知偏好")}</FieldLabel>
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-3">
              {NOTIFICATION_FIELDS.map((item) => (
                <label
                  key={item.key}
                  className="flex cursor-pointer items-center gap-2 py-1.5 text-sm max-sm:min-h-10"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={notifications[item.key]}
                    onChange={(event) =>
                      setNotifications((current) => ({
                        ...current,
                        [item.key]: event.target.checked,
                      }))
                    }
                  />
                  <span>{t(item.labelKey)}</span>
                </label>
              ))}
            </div>
          </Field>
        </FieldGroup>

        {formError ? (
          <p
            role="alert"
            className="max-h-20 shrink-0 overflow-y-auto px-4 pb-3 text-sm [overflow-wrap:anywhere] text-destructive sm:px-6"
          >
            {formError}
          </p>
        ) : null}

        <DialogFooter className="shrink-0 flex-row justify-end border-t px-4 py-3 sm:px-6">
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            {t("取消")}
          </Button>
          <Button type="submit" disabled={isSubmitting || isLoadingApps}>
            {isSubmitting ? (
              <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
            ) : null}
            {t(isEditing ? "保存" : "创建")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
