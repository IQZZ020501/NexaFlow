import { compareLiveStreamIds } from "@/lib/api/agents"
import { hasOlderQuestions, mergeAgentQuestion } from "@/lib/agent-questions"
import { isStaleRunSnapshot, isTerminalRunStatus } from "@/lib/run-state"
import { mergeRunWaiting, resumeRunFromEvent } from "@/lib/run-waiting"
import { sessionInputsAfterAnswerHandoff } from "@/lib/agent-session-handoff"
import {
  agentProcessKey,
  includesAgentProcessDelta,
  mergeAgentProcessEvent,
  mergeAgentProcessSnapshot,
} from "@/lib/agent-process-stream"
import type { AgentRun, AgentRunStreamEvent } from "@/lib/api/agents"

export function mergeInitialAgentRun(pendingRun: AgentRun, liveRun: AgentRun) {
  if (
    isStaleRunSnapshot(pendingRun, liveRun) ||
    hasOlderQuestions(pendingRun, liveRun)
  )
    return pendingRun
  const keepLiveAnswer = [
    "queued",
    "running",
    "awaiting_approval",
    "awaiting_input",
    "awaiting_child",
  ].includes(liveRun.status)
  return {
    ...liveRun,
    attachments: liveRun.attachments?.length
      ? liveRun.attachments
      : pendingRun.attachments,
    events: keepLiveAnswer
      ? mergeAgentProcessSnapshot(
          pendingRun.events,
          liveRun.events,
          agentProcessKey
        )
      : liveRun.events.length > 0
        ? liveRun.events
        : pendingRun.events,
    result:
      keepLiveAnswer && !liveRun.result ? pendingRun.result : liveRun.result,
    live_stream_epoch: keepLiveAnswer
      ? pendingRun.live_stream_epoch
      : undefined,
    live_stream_cursor: keepLiveAnswer
      ? pendingRun.live_stream_cursor
      : undefined,
  }
}

export function mergeAgentRunSnapshot(
  runs: AgentRun[],
  snapshot: AgentRun,
  placeholderId?: string
): AgentRun[] {
  const replaced = runs.map((run) => {
    if (placeholderId && run.id === placeholderId) {
      return mergeInitialAgentRun(run, snapshot)
    }
    return run.id === snapshot.id ? mergeInitialAgentRun(run, snapshot) : run
  })
  return replaced.some((run) => run.id === snapshot.id)
    ? replaced
    : [snapshot, ...replaced]
}

export function mergeAgentRunStreamEvent(
  runs: AgentRun[],
  runId: string,
  streamEvent: AgentRunStreamEvent,
  placeholderId?: string
): AgentRun[] {
  if (streamEvent.type === "question")
    return mergeAgentQuestion(runs, runId, streamEvent.question)
  if (streamEvent.type === "waiting")
    return runs.map((run) =>
      run.id === runId ? mergeRunWaiting(run, streamEvent) : run
    )
  if (streamEvent.type === "run" || streamEvent.type === "recovering") {
    return mergeAgentRunSnapshot(runs, streamEvent.run, placeholderId)
  }
  if (streamEvent.type === "process") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const key = agentProcessKey(streamEvent.event)
      const eventIndex = run.events.findIndex(
        (event) => agentProcessKey(event) === key
      )
      if (eventIndex === -1) {
        return {
          ...run,
          ...resumeRunFromEvent(run, streamEvent.sequence),
          events: [
            ...run.events,
            { ...streamEvent.event, sequence: streamEvent.sequence },
          ],
        }
      }
      const currentEvent = run.events[eventIndex]
      const nextEvent =
        currentEvent?.summary === "agent.preparing_tool_call" &&
        streamEvent.event.type === "tool"
          ? {
              ...streamEvent.event,
              input: Object.fromEntries(
                [
                  ...new Set([
                    ...Object.keys(currentEvent.input),
                    ...Object.keys(streamEvent.event.input),
                  ]),
                ].map((field) => {
                  const currentValue = currentEvent.input[field]
                  const nextValue = streamEvent.event.input[field]
                  return [
                    field,
                    typeof currentValue === "string" &&
                    typeof nextValue === "string" &&
                    currentValue.length > nextValue.length &&
                    currentValue.startsWith(nextValue)
                      ? currentValue
                      : (nextValue ?? currentValue),
                  ]
                })
              ),
            }
          : streamEvent.event
      return {
        ...run,
        ...resumeRunFromEvent(run, streamEvent.sequence),
        events: run.events.map((event, index) =>
          index === eventIndex
            ? mergeAgentProcessEvent(currentEvent, {
                ...nextEvent,
                sequence: streamEvent.sequence,
              })
            : event
        ),
      }
    })
  }
  if (streamEvent.type === "command_log") {
    return runs.map((run) => {
      if (run.id !== runId || run.status !== "running") return run
      const events = run.events.map((event) => {
        if (
          event.call_id !== streamEvent.call_id ||
          event.status !== "running" ||
          !["bash", "network_bash"].includes(event.tool_name) ||
          (event.stream_epoch && event.stream_epoch !== streamEvent.stream_epoch) ||
          includesAgentProcessDelta(event, streamEvent)
        )
          return event
        return {
          ...event,
          live_sequence: streamEvent.live_sequence,
          output: streamEvent.tail,
        }
      })
      return {
        ...run,
        ...resumeRunFromEvent(run),
        events,
      }
    })
  }
  if (streamEvent.type === "tool_input_delta") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const sameStream =
        !streamEvent.stream_epoch ||
        streamEvent.stream_epoch === run.live_stream_epoch
      if (
        sameStream &&
        streamEvent.live_sequence &&
        run.live_stream_cursor &&
        compareLiveStreamIds(
          streamEvent.live_sequence,
          run.live_stream_cursor
        ) <= 0
      ) {
        return run
      }
      let found = false
      const events = run.events.map((event) => {
        if (
          event.turn !== streamEvent.turn ||
          event.call_id !== streamEvent.call_id
        )
          return event
        found = true
        if (
          event.summary !== "agent.preparing_tool_call" ||
          includesAgentProcessDelta(event, streamEvent)
        ) {
          return event
        }
        const sameProcessStream =
          !streamEvent.stream_epoch ||
          streamEvent.stream_epoch ===
            (event.stream_epoch ?? run.live_stream_epoch)
        const input = sameProcessStream ? event.input : {}
        const current =
          typeof input[streamEvent.field] === "string"
            ? String(input[streamEvent.field])
            : ""
        return {
          ...event,
          stream_epoch: streamEvent.stream_epoch ?? event.stream_epoch,
          live_sequence: streamEvent.live_sequence ?? event.live_sequence,
          tool_name: streamEvent.tool_name || event.tool_name,
          tool_label: streamEvent.tool_name || event.tool_label,
          input: {
            ...input,
            [streamEvent.field]: streamEvent.replace
              ? streamEvent.delta
              : current + streamEvent.delta,
          },
        }
      })
      if (!found) {
        events.push({
          type: "tool",
          turn: streamEvent.turn,
          tool_name: streamEvent.tool_name,
          status: "running",
          summary: "agent.preparing_tool_call",
          call_id: streamEvent.call_id,
          tool_label: streamEvent.tool_name,
          tool_kind: "unknown",
          server_name: "",
          input: { [streamEvent.field]: streamEvent.delta },
          stream_epoch: streamEvent.stream_epoch,
          live_sequence: streamEvent.live_sequence,
          output: null,
          duration_ms: 0,
        })
      }
      return {
        ...run,
        ...resumeRunFromEvent(run),
        events,
        live_stream_epoch: streamEvent.stream_epoch ?? run.live_stream_epoch,
        live_stream_cursor: streamEvent.live_sequence ?? run.live_stream_cursor,
      }
    })
  }
  if (streamEvent.type === "reasoning_delta") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            const eventIndex = run.events.findIndex(
              (event) =>
                event.type === "thought" &&
                event.turn === streamEvent.turn &&
                event.summary !== "agent.analysis_plan"
            )
            const events = [...run.events]
            if (eventIndex === -1) {
              events.push({
                type: "thought",
                turn: streamEvent.turn,
                tool_name: "",
                status: "running",
                summary:
                  streamEvent.turn === 1
                    ? "agent.analyzing"
                    : "agent.reviewing_tool_results",
                call_id: "",
                tool_label: "",
                tool_kind: "unknown",
                server_name: "",
                input: {},
                output: null,
                duration_ms: 0,
                reasoning: streamEvent.delta,
                stream_epoch: streamEvent.stream_epoch,
                live_sequence: streamEvent.live_sequence,
              })
            } else {
              const current = events[eventIndex]
              if (
                current.status !== "running" ||
                includesAgentProcessDelta(current, streamEvent)
              ) {
                return run
              }
              const sameProcessStream =
                !streamEvent.stream_epoch ||
                streamEvent.stream_epoch ===
                  (current.stream_epoch ?? run.live_stream_epoch)
              events[eventIndex] = {
                ...current,
                stream_epoch: streamEvent.stream_epoch ?? current.stream_epoch,
                live_sequence:
                  streamEvent.live_sequence ?? current.live_sequence,
                reasoning: sameProcessStream
                  ? (current.reasoning ?? "") + streamEvent.delta
                  : streamEvent.delta,
              }
            }
            return {
              ...run,
              ...resumeRunFromEvent(run),
              result: sameStream ? run.result : "",
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
              events,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "answer_delta") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              ...resumeRunFromEvent(run),
              result: sameStream
                ? run.result + streamEvent.delta
                : streamEvent.delta,
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "answer_reset") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              ...resumeRunFromEvent(run),
              result: "",
              session_inputs: sessionInputsAfterAnswerHandoff(
                run,
                streamEvent.applied_inputs
              ),
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "approval_required") {
    return runs.map((run) =>
      run.id === runId && !isTerminalRunStatus(run.status)
        ? {
            ...run,
            status: "awaiting_approval" as const,
            waiting: null,
            last_error: streamEvent.reason,
          }
        : run
    )
  }
  if (streamEvent.type === "approval_resolved") {
    return runs.map((run) =>
      run.id === runId && !isTerminalRunStatus(run.status)
        ? { ...run, status: "queued" as const, waiting: null, last_error: null }
        : run
    )
  }
  if (streamEvent.type === "session_input") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const existing = (run.session_inputs ?? []).find(
        (input) => input.input_id === streamEvent.input_id
      )
      const sessionInput = {
        input_id: streamEvent.input_id,
        mode: "follow_up" as const,
        content: streamEvent.content,
        sequence: streamEvent.sequence,
        run_id: runId,
        status: existing?.status ?? ("queued" as const),
        previous_answer: existing?.previous_answer ?? null,
      }
      return {
        ...run,
        session_inputs: existing
          ? (run.session_inputs ?? []).map((input) =>
              input.input_id === streamEvent.input_id ? sessionInput : input
            )
          : [...(run.session_inputs ?? []), sessionInput],
      }
    })
  }
  if (streamEvent.type === "complete") {
    // Terminal events end the loading state even when the embedded run
    // snapshot is not yet terminal (e.g. an interrupted run the backend
    // reports as failed while its durable row still says running).
    return runs.map((run) =>
      run.id === streamEvent.run.id
        ? { ...streamEvent.run, status: "succeeded" as const }
        : run
    )
  }
  if (streamEvent.type === "error") {
    return runs.map((run) =>
      run.id === streamEvent.run.id
        ? {
            ...streamEvent.run,
            status:
              streamEvent.run.status === "cancelled" ||
              streamEvent.run.status === "failed"
                ? streamEvent.run.status
                : ("failed" as const),
          }
        : run
    )
  }
  // SSE data is decoded at runtime, so ignore unknown future events instead of
  // assuming every unrecognized payload contains a Run snapshot.
  return runs
}
