/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { cleanup, screen } from "@testing-library/react"

import { LanguageProvider } from "@/contexts/language-provider"
import { RunWaitingNotice } from "@/components/agents/run-waiting-notice"
import { mergeAgentRunStreamEvent } from "@/components/agents/agent-run-events"
import { mergePublicRunEvent } from "@/components/agents/public-agent-chat"
import type { AgentRun, RunWaitingEvent } from "@/lib/api/agents"
import type { ExternalAgentRun } from "@/lib/api/public-agents"
import { getErrorMessage } from "@/lib/errors"
import { mergeRunWaiting, runWaitingLabel } from "@/lib/run-waiting"
import type { TFunction } from "@/i18n"

import { renderPage } from "./helpers/dom"

afterEach(cleanup)
const t = ((key: string) => key) as TFunction
const waiting: RunWaitingEvent = {
  type: "waiting",
  sequence: 12,
  status: "queued",
  waiting: { reason: "model_capacity" },
}

test("waiting preserves live output, progress and the existing stream cursor", () => {
  const run = {
    id: "run-1",
    status: "running",
    result: "partial answer",
    events: [],
    live_stream_epoch: "worker-1",
    live_stream_cursor: "10-0",
  } as unknown as AgentRun
  const consoleRun = mergeAgentRunStreamEvent([run], run.id, waiting)[0]
  const publicRun = mergePublicRunEvent(
    [{ ...run, progress: [] } as unknown as ExternalAgentRun],
    run.id,
    waiting,
    "pending"
  )[0]
  for (const next of [consoleRun, publicRun]) {
    expect(next.status).toBe("queued")
    expect(next.result).toBe("partial answer")
    expect(next.live_stream_cursor).toBe("10-0")
    expect(next.waiting?.reason).toBe("model_capacity")
  }
  expect(
    mergeRunWaiting(consoleRun, { ...waiting, sequence: 11, waiting: null })
  ).toBe(consoleRun)
  const resumed = mergeRunWaiting(consoleRun, {
    ...waiting,
    sequence: 13,
    status: "running",
    waiting: null,
  })
  expect(resumed.waiting).toBeNull()
  expect(resumed.result).toBe("partial answer")
})

test("late wait events cannot revive terminal runs", () => {
  for (const status of ["cancelled", "succeeded", "failed"]) {
    const run = { id: "run-1", status, outputs: { result: "kept" } }
    expect(mergeRunWaiting(run, waiting)).toBe(run)
  }
})

test("late approval events cannot revive terminal runs", () => {
  const approval = {
    type: "approval_required",
    sequence: 1,
    call_id: "call-1",
    reason: "Pending approval",
  } as const
  for (const status of ["cancelled", "succeeded", "failed"] as const) {
    const run = { id: "run-1", status } as AgentRun
    const publicRun = { id: "run-1", status } as ExternalAgentRun
    expect(mergeAgentRunStreamEvent([run], run.id, approval)[0]).toBe(run)
    expect(
      mergeAgentRunStreamEvent([run], run.id, {
        ...approval,
        type: "approval_resolved",
        decision: "approved",
      })[0]
    ).toBe(run)
    expect(
      mergePublicRunEvent([publicRun], run.id, approval, "pending")[0]
    ).toBe(publicRun)
  }
})

test("renders the waiting reason and removes it when execution resumes", () => {
  const view = renderPage(<RunWaitingNotice waiting={waiting.waiting} />)
  expect(screen.getByRole("status").textContent).toBe("等待模型调用名额")
  view.rerender(
    <LanguageProvider>
      <RunWaitingNotice waiting={null} />
    </LanguageProvider>
  )
  expect(screen.queryByRole("status")).toBeNull()
})

test("maps capacity, rate and queue errors to translated messages", () => {
  expect(runWaitingLabel({ reason: "worker" }, t)).toBe("等待执行")
  expect(runWaitingLabel({ reason: "run_capacity" }, t)).toBe(
    "等待可用执行名额"
  )
  expect(runWaitingLabel({ reason: "model_rate_limit" }, t)).toBe(
    "等待模型限流恢复"
  )
  expect(
    getErrorMessage(new Error("Run queue is full. Please try again later."), t)
  ).toBe("任务排队已满，请稍后重试")
  expect(
    getErrorMessage(
      new Error("Workspace run queue is full. Please try again later."),
      t
    )
  ).toBe("工作空间任务排队已满，请稍后重试")
  expect(
    getErrorMessage(new Error("Run queue wait deadline exceeded."), t)
  ).toBe("任务排队等待已超时")
})
