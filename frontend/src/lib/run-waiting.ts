import type { RunWaiting, RunWaitingEvent } from "@/lib/api/agents"
import type { TFunction } from "@/i18n"

export function runWaitingLabel(waiting: RunWaiting, t: TFunction) {
  if (waiting.reason === "model_capacity") return t("等待模型调用名额")
  if (waiting.reason === "model_rate_limit") return t("等待模型限流恢复")
  if (waiting.reason === "run_capacity") return t("等待可用执行名额")
  return t("等待执行")
}

export function mergeRunWaiting<
  T extends { status: string; waiting_sequence?: number },
>(run: T, event: RunWaitingEvent): T & { waiting?: RunWaiting | null } {
  if (["succeeded", "failed", "cancelled", "awaiting_input"].includes(run.status)) return run
  if (
    event.sequence !== undefined &&
    event.sequence <= (run.waiting_sequence ?? -1)
  )
    return run
  return {
    ...run,
    status: event.status,
    waiting: event.waiting,
    waiting_sequence: event.sequence,
  }
}

export function resumeRunFromEvent<
  T extends {
    status: string
    waiting?: RunWaiting | null
    waiting_sequence?: number
  },
>(run: T, sequence?: number): { status: T["status"]; waiting: RunWaiting | null | undefined } {
  const clearsWaiting =
    sequence === undefined || sequence > (run.waiting_sequence ?? -1)
  return {
    status:
      clearsWaiting && run.status === "queued"
        ? ("running" as T["status"])
        : run.status,
    waiting: clearsWaiting ? null : run.waiting,
  }
}
