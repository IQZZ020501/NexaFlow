import { agentCallKey } from "@/lib/agent-process-stream"
import type { AgentToolCall } from "@/lib/api/agents"
import { isAutomationTool } from "@/lib/tool-display"

// Automation decisions are bound to the turn whose preview the user saw.
// Other tools use the provider's original call ID for the approval endpoint.
export function toolApprovalTarget(call: AgentToolCall) {
  const automation =
    call.tool_kind === "builtin" &&
    isAutomationTool(call.tool_name) &&
    call.tool_name !== "list_automations"
  return {
    automation,
    decisionId: automation ? agentCallKey(call) : call.call_id,
  }
}

export function applyToolDecision(
  calls: AgentToolCall[],
  decisionId: string,
  decision: "approve" | "reject"
): AgentToolCall[] {
  return calls.map((call) =>
    (call.status === "awaiting_approval" ||
      (call.status === "uncertain" && decision === "reject")) &&
    toolApprovalTarget(call).decisionId === decisionId
      ? { ...call, status: decision === "approve" ? "approved" : "rejected" }
      : call
  )
}

// A list request started before the decision can finish after it. A later
// uncertain outcome still needs attention, even if execution was approved.
export function mergeToolCallApprovals(
  current: AgentToolCall[] | undefined,
  incoming: AgentToolCall[]
) {
  if (!current?.length) return incoming
  const previous = new Map(current.map((call) => [agentCallKey(call), call]))
  return incoming.map((call) => {
    const prior = previous.get(agentCallKey(call))
    if (
      prior &&
      ((call.status === "awaiting_approval" &&
        prior.status !== "awaiting_approval" &&
        prior.status !== "pending") ||
        (call.status === "uncertain" && prior.status === "rejected"))
    )
      return prior
    return call
  })
}
