"use client"

import * as React from "react"
import { ChevronRightIcon, CircleCheckIcon } from "lucide-react"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import type { TFunction } from "@/i18n"
import type { AgentQuestion, AgentRunEvent } from "@/lib/api/agents"
import type { ExternalAgentProgressEvent } from "@/lib/api/public-agents"
import {
  commandFailure,
  toolActivityName,
  toolInputSummary,
} from "@/lib/tool-display"
import { cn } from "@/lib/utils"

type ProcessStep = AgentQuestion | AgentRunEvent | ExternalAgentProgressEvent

function completedTool(step: ProcessStep, t: TFunction) {
  if (!("type" in step) || step.status !== "succeeded" || !step.tool_name)
    return
  if (step.tool_name === "spawn_agent") return
  if (step.type === "knowledge")
    return { ...step, tool_kind: "knowledge" as const }
  if (step.type === "tool" && !commandFailure(step, t)) return step
}

/** Fold adjacent successes by tool identity, since different tools can share a label. */
export function renderProcessSteps<T extends ProcessStep>(
  steps: T[],
  t: TFunction,
  renderStep: (step: T, index: number, defaultOpen: boolean) => React.ReactNode
) {
  const rows: React.ReactNode[] = []
  for (let index = 0; index < steps.length;) {
    const start = index
    const first = steps[index++]
    const tool = completedTool(first, t)
    while (tool && index < steps.length) {
      const next = completedTool(steps[index], t)
      if (
        !next ||
        next.tool_name !== tool.tool_name ||
        next.tool_kind !== tool.tool_kind ||
        next.server_name !== tool.server_name ||
        (tool.tool_name === "connect_integration" &&
          next.input?.provider !== tool.input?.provider)
      )
        break
      index++
    }
    if (!tool || index === start + 1) {
      rows.push(renderStep(first, start, false))
      continue
    }
    const calls = steps.slice(start, index)
    rows.push(
      <AgentToolCallRow
        key={`tools-${"id" in tool ? tool.id : tool.call_id}-${start}`}
        title={t("{tool} × {count}", {
          tool: toolActivityName(tool, t),
          count: calls.length,
        })}
        sourceName={tool.server_name}
        detail={t("完成")}
        icon={
          <BuiltinToolIcon
            inProcess
            functionName={tool.tool_name}
            toolKind={tool.tool_kind}
            provider={tool.input?.provider}
          />
        }
        statusIcon={<CircleCheckIcon className="size-3.5 shrink-0" />}
      >
        {() =>
          calls.map((step, offset) => renderStep(step, start + offset, true))
        }
      </AgentToolCallRow>
    )
  }
  return rows
}

/** A compact tool summary that keeps the full input and result on demand. */
export function AgentToolCallRow({
  title,
  agentName,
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
  agentName?: string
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
      {agentName && icon}
      <span
        className={cn("bui-tool-icon", agentName && "order-last")}
        aria-hidden="true"
      >
        {!agentName && <span className="bui-tool-icon-glyph">{icon}</span>}
        {expandable ? <ChevronRightIcon className="bui-tool-chevron" /> : null}
      </span>
      <span className="bui-tool-main">
        {agentName ? (
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
            <span className="bui-tool-label">{agentName}</span>
            <span className="truncate text-xs" title={title}>
              {title}
            </span>
          </span>
        ) : (
          <span
            className="bui-tool-label"
            title={sourceName ? `${title} @ ${sourceName}` : title}
          >
            <span>{title}</span>
            {sourceName ? (
              <span className="bui-tool-source">@ {sourceName}</span>
            ) : null}
          </span>
        )}
        {summary && !isOpen ? (
          <span
            className={cn("bui-tool-chip", summary.isCode && "font-mono")}
            title={summary.fullText}
          >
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
