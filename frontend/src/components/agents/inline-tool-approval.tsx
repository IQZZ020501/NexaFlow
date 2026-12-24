"use client"

import type { ReactNode } from "react"
import { LoaderCircleIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { languageLocales, type TFunction } from "@/i18n"
import { toolApprovalTarget } from "@/lib/agent-tool-approval"
import type { AgentToolCall } from "@/lib/api/agents"
import type { AutomationTriggerConfig } from "@/lib/api/automations"
import { getErrorMessage } from "@/lib/errors"
import { toolDisplayName, toolSourceDisplayName } from "@/lib/tool-display"
import { formatScheduleSummary } from "@/components/automations/automation-badges"
import { Button } from "@/components/ui/button"

function AutomationPreview({
  input,
  t,
}: {
  input: AgentToolCall["arguments"]
  t: TFunction
}) {
  const { language } = useLanguage()
  const trigger = input.trigger_type
  const rows = [
    [t("名称"), input.current_name ?? input.name],
    [t("任务 ID"), input.automation_id],
    [
      t("目标应用"),
      input.is_personal_mailbox
        ? `${input.target_app_name} ${t("个人快照")}`
        : `${input.target_app_name} v${input.target_version_number}`,
    ],
    [t("新名称"), input.current_name ? input.name : undefined],
    [
      t("自动化确认时间"),
      trigger === "daily" || trigger === "weekly" || trigger === "once"
        ? formatScheduleSummary(
            {
              trigger_type: trigger,
              trigger_config: input.trigger_config as AutomationTriggerConfig,
            },
            languageLocales[language],
            t
          )
        : undefined,
    ],
    [t("任务提示词"), input.prompt],
    [
      t("审批模式"),
      input.approval_mode === "ask_risky" ? t("按策略自动执行") : undefined,
    ],
  ] as const
  return (
    <dl className="grid min-w-0 gap-2 text-xs leading-5">
      {rows.map(([label, value]) =>
        typeof value === "string" ? (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="max-h-48 overflow-auto wrap-anywhere whitespace-pre-wrap">
              {value}
            </dd>
          </div>
        ) : null
      )}
    </dl>
  )
}

export function ToolApprovalCard({
  title,
  toolName,
  serverName,
  input,
  preview,
  description,
  caption,
  error,
  children,
  t,
}: {
  title: string
  toolName: string
  serverName?: string
  input: Record<string, unknown>
  preview?: ReactNode
  description?: string
  caption?: string
  error?: string
  children: ReactNode
  t: TFunction
}) {
  return (
    <section className="agent-beautiful bui-approval-card">
      <div className="bui-approval-heading">
        <p className="bui-approval-title">{title}</p>
        <p className="bui-approval-tool">
          {toolName}
          {serverName ? ` @ ${serverName}` : ""}
        </p>
      </div>
      {description ? (
        <p className="px-4 pb-3 text-xs leading-5 text-muted-foreground">
          {description}
        </p>
      ) : null}
      {error ? (
        <p className="px-4 pb-3 text-xs leading-5 text-destructive">{error}</p>
      ) : null}
      <div className="bui-approval-input">
        {preview ?? (
          <>
            <p>{t("调用输入")}</p>
            <pre className="font-mono">{JSON.stringify(input, null, 2)}</pre>
          </>
        )}
      </div>
      <div className="bui-approval-footer">
        <span className="bui-approval-caption">{caption ?? t("等待确认")}</span>
        <div className="bui-approval-actions">{children}</div>
      </div>
    </section>
  )
}

export function InlineToolApproval({
  runId,
  call,
  resolvingCallId,
  onDecision,
  t,
}: {
  runId: string
  call: AgentToolCall
  resolvingCallId: string | null
  onDecision: (callId: string, decision: "approve" | "reject") => void
  t: TFunction
}) {
  const isUncertain = call.status === "uncertain"
  const { automation, decisionId } = toolApprovalTarget(call)
  const deleting = automation && call.tool_name === "delete_automation"
  const isResolving = resolvingCallId === `${runId}:${decisionId}`
  const toolName = toolDisplayName(
    {
      kind: call.tool_kind,
      function_name: call.tool_name,
      display_name: call.tool_name,
      description: "",
    },
    t
  )
  const serverName = toolSourceDisplayName(
    { name: call.server_name, kind: call.tool_kind },
    t
  )

  return (
    <ToolApprovalCard
      title={t(isUncertain ? "工具执行结果不确定" : "工具调用需要确认")}
      toolName={toolName}
      serverName={call.server_name ? serverName : undefined}
      input={call.arguments}
      preview={
        automation ? (
          <AutomationPreview input={call.arguments} t={t} />
        ) : undefined
      }
      description={
        isUncertain
          ? t(
              "调用可能已在外部服务执行，请先核对结果。选择“不重试并继续”可继续对话。"
            )
          : deleting
            ? t("删除自动化说明", { name: String(call.arguments.current_name) })
            : undefined
      }
      caption={isUncertain ? t("等待核对结果") : undefined}
      error={
        call.last_error
          ? getErrorMessage(new Error(call.last_error), t)
          : undefined
      }
      t={t}
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isResolving}
        onClick={() => onDecision(decisionId, "reject")}
      >
        {isResolving ? (
          <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
        ) : null}
        {t(isUncertain ? "不重试并继续" : "拒绝")}
      </Button>
      {!isUncertain ? (
        <Button
          type="button"
          variant={deleting ? "destructive" : "default"}
          size="sm"
          disabled={isResolving}
          onClick={() => onDecision(decisionId, "approve")}
        >
          {isResolving ? (
            <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
          ) : null}
          {t("批准并执行")}
        </Button>
      ) : null}
    </ToolApprovalCard>
  )
}
