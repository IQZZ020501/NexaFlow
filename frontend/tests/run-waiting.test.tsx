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

test("live execution events clear queued waiting state before the next poll", () => {
  const queuedConsole = {
    id: "run-1",
    status: "queued",
    result: "",
    events: [],
    waiting: { reason: "worker" },
  } as unknown as AgentRun
  const queuedPublic = {
    id: "run-1",
    status: "queued",
    result: "",
    progress: [],
    waiting: { reason: "worker" },
  } as unknown as ExternalAgentRun

  for (const event of [
    {
      type: "process",
      sequence: 2,
      event: {
        type: "thought",
        turn: 1,
        tool_name: "",
        status: "running",
        summary: "agent.analyzing",
        call_id: "",
        tool_label: "",
        tool_kind: "unknown",
        server_name: "",
        input: {},
        output: null,
        duration_ms: 0,
      },
    },
    {
      type: "reasoning_delta",
      turn: 1,
      delta: "thinking",
      stream_epoch: "worker-1",
      live_sequence: "1-0",
    },
    {
      type: "tool_input_delta",
      turn: 1,
      call_id: "call-1",
      tool_name: "knowledge_search",
      field: "query",
      delta: "files",
      stream_epoch: "worker-1",
      live_sequence: "2-0",
    },
    {
      type: "answer_delta",
      delta: "Found it",
      stream_epoch: "worker-1",
      live_sequence: "3-0",
    },
  ] as const) {
    const next = mergeAgentRunStreamEvent(
      [queuedConsole],
      "run-1",
      event as never
    )[0]
    expect(next.status).toBe("running")
    expect(next.waiting).toBeNull()
  }

  for (const event of [
    {
      type: "progress",
      sequence: 2,
      event: {
        id: "analysis-1",
        type: "analysis",
        status: "running",
        stage: "running",
        turn: 1,
        count: null,
        hits: [],
      },
    },
    {
      type: "reasoning_delta",
      turn: 1,
      delta: "thinking",
      stream_epoch: "worker-1",
      live_sequence: "1-0",
    },
    {
      type: "tool_input_delta",
      id: "tool-1",
      turn: 1,
      tool_name: "knowledge_search",
      field: "query",
      delta: "files",
      stream_epoch: "worker-1",
      live_sequence: "2-0",
    },
    {
      type: "answer_delta",
      delta: "Found it",
      stream_epoch: "worker-1",
      live_sequence: "3-0",
    },
  ] as const) {
    const next = mergePublicRunEvent(
      [queuedPublic],
      "run-1",
      event as never,
      "pending"
    )[0]
    expect(next.status).toBe("running")
    expect(next.waiting).toBeNull()
  }

  const replayed = mergeAgentRunStreamEvent(
    [{ ...queuedConsole, waiting_sequence: 5 }],
    "run-1",
    {
      type: "process",
      sequence: 4,
      event: {
        type: "thought",
        turn: 1,
        tool_name: "",
        status: "running",
        summary: "agent.analyzing",
        call_id: "",
        tool_label: "",
        tool_kind: "unknown",
        server_name: "",
        input: {},
        output: null,
        duration_ms: 0,
      },
    } as never
  )[0]
  expect(replayed.status).toBe("queued")
  expect(replayed.waiting?.reason).toBe("worker")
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
