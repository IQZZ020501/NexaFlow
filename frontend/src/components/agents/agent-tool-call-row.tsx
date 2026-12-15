"use client"

import * as React from "react"
import { ChevronRightIcon, CircleCheckIcon } from "lucide-react"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import type { TFunction } from "@/i18n"
import type { AgentQuestion, AgentRunEvent } from "@/lib/api/agents"
import type { ExternalAgentProgressEvent } from "@/lib/api/public-agents"
import { toolInputSummary } from "@/lib/tool-display"
import { cn } from "@/lib/utils"

type ProcessStep = AgentQuestion | AgentRunEvent | ExternalAgentProgressEvent

function isCompletedRead(step: ProcessStep) {
  return (
    "type" in step &&
    step.type === "tool" &&
    step.tool_name === "read_tool_result" &&
    step.status === "succeeded"
  )
}

/** Fold only adjacent successful reads. Keep errors and live calls visible. */
export function renderProcessSteps<T extends ProcessStep>(
  steps: T[],
  t: TFunction,
  renderStep: (step: T, index: number, defaultOpen: boolean) => React.ReactNode
) {
  const rows: React.ReactNode[] = []
  for (let index = 0; index < steps.length;) {
    const start = index
    const first = steps[index++]
    if (isCompletedRead(first)) {
      while (index < steps.length && isCompletedRead(steps[index])) index++
    }
    if (index === start + 1) {
      rows.push(renderStep(first, start, false))
      continue
    }
    const reads = steps.slice(start, index)
    rows.push(
      <AgentToolCallRow
        key={`reads-${"id" in first ? first.id : first.call_id}-${start}`}
        title={t("读取工具结果 × {count}", { count: reads.length })}
        detail={t("完成")}
        icon={
          <BuiltinToolIcon
            functionName="read_tool_result"
            className="size-3.5"
          />
        }
        statusIcon={<CircleCheckIcon className="size-3.5 shrink-0" />}
      >
        {() =>
          reads.map((step, offset) => renderStep(step, start + offset, true))
        }
      </AgentToolCallRow>
    )
  }
  return rows
}

/** A compact tool summary that keeps the full input and result on demand. */
export function AgentToolCallRow({
  title,
  functionName,
  sourceName,
  icon,
  statusIcon,
  detail,
  input,
  expandable = true,
  defaultOpen = false,
  children,
}: {
  title: string
  functionName?: string
  sourceName?: string
  icon: React.ReactNode
  statusIcon: React.ReactNode
  detail?: string | null
  input?: Record<string, unknown>
  expandable?: boolean
  defaultOpen?: boolean
  children: () => React.ReactNode
}) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen)
  const contentId = React.useId()
  const summary = toolInputSummary(input)
  const heading = (
    <>
      <span className="bui-tool-icon" aria-hidden="true">
        <span className="bui-tool-icon-glyph">{icon}</span>
        {expandable ? <ChevronRightIcon className="bui-tool-chevron" /> : null}
      </span>
      <span className="bui-tool-main">
        <span
          className="bui-tool-label"
          title={sourceName ? `${title} @ ${sourceName}` : title}
        >
          <span>{title}</span>
          {sourceName ? (
            <span className="bui-tool-source">@ {sourceName}</span>
          ) : null}
        </span>
        {summary && !isOpen ? (
          <span className={cn("bui-tool-chip", summary.isCode && "font-mono")}>
            {summary.text}
          </span>
        ) : null}
        {detail ? (
          <span className="bui-tool-detail" title={detail}>
            {detail}
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center">{statusIcon}</span>
    </>
  )

  return (
    <div className="agent-beautiful min-w-0">
      {expandable ? (
        <button
          type="button"
          className="bui-tool-trigger"
          data-summary={Boolean(summary) && !isOpen}
          aria-expanded={isOpen}
          aria-controls={isOpen ? contentId : undefined}
          onClick={() => setIsOpen((current) => !current)}
        >
          {heading}
        </button>
      ) : (
        <div className="bui-tool-trigger" data-summary={Boolean(summary)}>
          {heading}
        </div>
      )}
      {expandable && isOpen ? (
        <div id={contentId} className="bui-tool-content">
          {functionName && functionName !== title ? (
            <p className="text-[11px] text-muted-foreground">
              <code>{functionName}</code>
            </p>
          ) : null}
          {children()}
        </div>
      ) : null}
    </div>
  )
}
