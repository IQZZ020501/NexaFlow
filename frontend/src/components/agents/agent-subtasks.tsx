"use client"

import { CircleCheckIcon, CircleXIcon, LoaderCircleIcon } from "lucide-react"

import { ProcessIcon } from "@/components/tools/process-icon"
import type { TFunction } from "@/i18n"
import type { AgentRun } from "@/lib/api/agents"
import type { ExternalAgentRun } from "@/lib/api/public-agents"
import { isTerminalRunStatus } from "@/lib/run-state"
import { toolActivityName } from "@/lib/tool-display"
import type { ProcessEvent } from "./agent-execution-process"
import { AgentToolCallRow } from "./agent-tool-call-row"
import { SubagentAvatar, subagentProfile } from "./subagent-avatar"

type Subtask = {
  agent_id: string
  role: string
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled"
  tools: { name: string; label?: string; status: string }[]
  result?: string
  truncated?: boolean
}

function isSubtask(value: unknown): value is Subtask {
  if (!value || typeof value !== "object") return false
  const task = value as Partial<Subtask>
  return (
    typeof task.agent_id === "string" &&
    typeof task.role === "string" &&
    ["queued", "running", "succeeded", "failed", "cancelled"].includes(
      task.status ?? ""
    ) &&
    Array.isArray(task.tools) &&
    task.tools.every(
      (tool) =>
        typeof tool?.name === "string" &&
        typeof tool.status === "string" &&
        (tool.label == null || typeof tool.label === "string")
    ) &&
    (task.result == null || typeof task.result === "string")
  )
}

function delegatedTask(event: ProcessEvent) {
  if (
    event.type === "tool" &&
    event.tool_kind === "builtin" &&
    event.tool_name === "spawn_agent" &&
    isSubtask(event.output)
  )
    return event.output
}

/** Keep one group per answer, anchored at the first actual delegation. */
export function subtaskSteps(events: ProcessEvent[], terminal: boolean) {
  const tasks: Subtask[] = []
  let anchor: ProcessEvent | undefined
  const visible = events.filter((event) => {
    if (event.type !== "tool") return true
    if (event.tool_name === "wait_agent" && event.tool_kind !== "mcp")
      return event.status === "failed"
    const task = delegatedTask(event)
    if (!task) return true
    anchor ??= event
    tasks.push(
      terminal && !isTerminalRunStatus(task.status)
        ? { ...task, status: "cancelled" }
        : task
    )
    return anchor === event
  })
  return { tasks, anchor, visible }
}

function statusText(status: string, t: TFunction) {
  if (status === "queued") return t("等待执行")
  if (status === "failed") return t("失败")
  if (status === "cancelled") return t("已停止")
  if (status === "succeeded") return t("已完成")
  return t("运行中")
}

function StatusIcon({ status }: { status: string }) {
  if (status === "succeeded") return <CircleCheckIcon className="size-3.5" />
  if (status === "cancelled" || status === "failed")
    return (
      <CircleXIcon
        className={
          status === "failed" ? "size-3.5 text-destructive" : "size-3.5"
        }
      />
    )
  return (
    <LoaderCircleIcon className="size-3.5 animate-spin motion-reduce:animate-none" />
  )
}

export function AgentSubtasks({
  run,
  tasks,
  t,
}: {
  run: AgentRun | ExternalAgentRun
  tasks: Subtask[]
  t: TFunction
}) {
  // Follow-up answers have their own groups, but share the Run's roster.
  const events = "events" in run ? run.events : run.progress
  const order = events.flatMap((event) => {
    const task = delegatedTask(event)
    return task ? [task.agent_id] : []
  })
  const done = tasks.filter((task) => isTerminalRunStatus(task.status)).length
  const status =
    done < tasks.length
      ? "running"
      : tasks.some((task) => task.status === "failed")
        ? "failed"
        : tasks.some((task) => task.status === "cancelled")
          ? "cancelled"
          : "succeeded"

  return (
    <AgentToolCallRow
      title={t("子任务")}
      icon={<ProcessIcon name="robot" />}
      statusIcon={<StatusIcon status={status} />}
      detail={t("已结束 {done}/{total}", { done, total: tasks.length })}
      defaultOpen
    >
      {() =>
        tasks.map((task) => {
          const profile = subagentProfile(run.id, order.indexOf(task.agent_id))
          return (
            <AgentToolCallRow
              key={task.agent_id}
              agentName={t(profile.name)}
              title={task.role}
              detail={statusText(task.status, t)}
              icon={<SubagentAvatar profile={profile} />}
              statusIcon={<StatusIcon status={task.status} />}
              expandable={!!task.result || task.tools.length > 0}
            >
              {() => (
                <>
                  {task.tools.map((tool, index) => (
                    <div
                      className="flex min-w-0 items-center justify-between gap-2 text-muted-foreground"
                      key={index}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {toolActivityName(
                          { tool_name: tool.name, tool_label: tool.label },
                          t
                        )}
                      </span>
                      <span className="shrink-0">
                        {statusText(
                          isTerminalRunStatus(task.status) &&
                            !isTerminalRunStatus(tool.status)
                            ? "cancelled"
                            : tool.status,
                          t
                        )}
                      </span>
                    </div>
                  ))}
                  {task.result && (
                    <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                      {task.result}
                    </p>
                  )}
                  {task.truncated && (
                    <p className="text-muted-foreground">
                      {t("内容过长已截断")}
                    </p>
                  )}
                </>
              )}
            </AgentToolCallRow>
          )
        })
      }
    </AgentToolCallRow>
  )
}
