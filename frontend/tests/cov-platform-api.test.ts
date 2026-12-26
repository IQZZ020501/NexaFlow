import { afterEach, describe, expect, test } from "bun:test"

import { request, requestText } from "@/lib/api-client"
import { refreshAccessToken } from "@/lib/api/auth"
import {
  approveAutomationToolCall,
  automationWebhookUrl,
  cancelAutomationExecution,
  deleteAutomation,
  executeAutomationNow,
  getAutomation,
  listAutomations,
  pauseAutomation,
  resumeAutomation,
  rotateAutomationWebhookSecret,
  submitAutomationWorkflowForm,
} from "@/lib/api/automations"
import {
  bindEnterpriseIdentity,
  listPublicEnterpriseConnections,
} from "@/lib/api/enterprise-identity"
import {
  authorizeMcpOAuth,
  completeMcpOAuth,
  disconnectMcpOAuth,
} from "@/lib/api/mcp"
import {
  type MessageStreamEvent,
  observeMessageStream,
} from "@/lib/api/messages"
import {
  listAllAuditLogs,
  listAllSystemLogs,
  listAllWorkspaceAuditLogs,
  listAllWorkspaceMembers,
} from "@/lib/api/system"
import {
  listAllToolPermissions,
  listAllTools,
  listAllToolSources,
} from "@/lib/api/tools"
import { jsonResponse, resetFetch, withFetch } from "./helpers/dom"

afterEach(() => {
  resetFetch()
})

describe("api/messages observeMessageStream coverage", () => {
  test("handles unavailable events, malformed JSON, workspace/user cursors, missing body, 5xx reconnect, and abort during reconnect", async () => {
    const originalSetTimeout = window.setTimeout
    const originalClearTimeout = window.clearTimeout
    let pendingTimerCallback: (() => void) | null = null

    window.setTimeout = ((cb: () => void) => {
      pendingTimerCallback = cb
      return 12345 as unknown as ReturnType<typeof window.setTimeout>
    }) as typeof window.setTimeout
    window.clearTimeout = (() => {
      pendingTimerCallback = null
    }) as typeof window.clearTimeout

    try {
      const requests: string[] = []
      const events: MessageStreamEvent[] = []
      const connections: boolean[] = []
      let call = 0
      const controller = new AbortController()

      withFetch(async (url) => {
        requests.push(url)
        call += 1
        if (call === 1) {
          // 503 triggers reconnect path (lines 272-274)
          return new Response("busy", { status: 503 })
        }
        if (call === 2) {
          // Missing body triggers line 169 and catch/waitForReconnect (line 295)
          return {
            ok: true,
            status: 200,
            body: null,
          } as unknown as Response
        }
        if (call === 3) {
          // Stream with workspace: id, user: id, invalid JSON, and unavailable event
          const payload = [
            "id: workspace:w-1",
            'data: {"type":"announcement.published","message_id":"m1","scope_type":"workspace","workspace_id":"ws-1"}',
            "",
            "id: user:u-1",
            'data: {"type":"notification","id":"n1","workspace_id":"ws-1","event_type":"succeeded","automation_id":null,"execution_id":null,"run_id":null,"title":"Done"}',
            "",
            "id: bad:1",
            "data: {not-valid-json",
            "",
            "event: unavailable",
            "data: {}",
            "",
          ].join("\n")
          const stream = new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new TextEncoder().encode(payload))
              ctrl.close()
            },
          })
          return new Response(stream, { status: 200 })
        }
        // 4th call: return 500, then abort while waiting for reconnect
        return new Response("err", { status: 500 })
      })

      const done = observeMessageStream(
        "tok",
        "ws-1",
        controller.signal,
        (e) => events.push(e),
        (c) => connections.push(c)
      )

      // Wait for call 1 -> waitForReconnect timer
      await Bun.sleep(10)
      expect(pendingTimerCallback).not.toBeNull()
      ;(pendingTimerCallback as unknown as () => void)()

      // Wait for call 2 -> missing body -> catch -> waitForReconnect timer
      await Bun.sleep(10)
      expect(pendingTimerCallback).not.toBeNull()
      ;(pendingTimerCallback as unknown as () => void)()

      // Wait for call 3 -> SSE parsed -> unavailable -> waitForReconnect timer
      await Bun.sleep(10)
      expect(pendingTimerCallback).not.toBeNull()
      ;(pendingTimerCallback as unknown as () => void)()

      // Wait for call 4 -> 500 -> waitForReconnect -> abort mid-wait (covers onAbort)
      await Bun.sleep(10)
      controller.abort()

      await done
      expect(events).toHaveLength(2)
      expect(requests[3]).toContain("workspace_after=w-1")
      expect(requests[3]).toContain("notification_after=u-1")
      expect(connections).toContain(true)
      expect(connections).toContain(false)

      // Also test waitForReconnect when signal is already aborted before retry
      const alreadyAborted = new AbortController()
      let abortedCall = 0
      withFetch(async () => {
        abortedCall += 1
        alreadyAborted.abort()
        return new Response("busy", { status: 503 })
      })
      await observeMessageStream("tok", null, alreadyAborted.signal, () => {})
      expect(abortedCall).toBe(1)
    } finally {
      window.setTimeout = originalSetTimeout
      window.clearTimeout = originalClearTimeout
    }
  })
})

describe("api/automations coverage", () => {
  test("calls all uncovered endpoints and automationWebhookUrl branches", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = []
    withFetch(async (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body })
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      return jsonResponse({ ok: true })
    })

    await listAutomations("tok", "ws-1", { target_app_id: "app-1" })
    await getAutomation("tok", "ws-1", "auto-1")
    await deleteAutomation("tok", "ws-1", "auto-1")
    await pauseAutomation("tok", "ws-1", "auto-1")
    await resumeAutomation("tok", "ws-1", "auto-1")
    await rotateAutomationWebhookSecret("tok", "ws-1", "auto-1")
    await executeAutomationNow("tok", "ws-1", "auto-1", "req-1")
    await executeAutomationNow("tok", "ws-1", "auto-1")
    await cancelAutomationExecution("tok", "ws-1", "auto-1", "exec-1")
    await approveAutomationToolCall("tok", "ws-1", "auto-1", "exec-1", "call/1", true)
    await submitAutomationWorkflowForm("tok", "ws-1", "auto-1", "exec-1", {
      runtime_node_id: "node-1",
      data: { field: "value" },
    })

    expect(calls.some((c) => c.url.includes("target_app_id=app-1"))).toBe(true)
    expect(calls.some((c) => c.url.endsWith("/auto-1/pause"))).toBe(true)
    expect(calls.some((c) => c.url.endsWith("/auto-1/resume"))).toBe(true)
    expect(calls.some((c) => c.url.endsWith("/webhook-secret/rotate"))).toBe(true)
    expect(calls.some((c) => c.url.includes("call%2F1/approval"))).toBe(true)
    expect(calls.some((c) => c.url.endsWith("/exec-1/form"))).toBe(true)

    expect(automationWebhookUrl(null)).toBe("")
    expect(automationWebhookUrl("/api/v1/hooks/1")).toContain("/api/v1/hooks/1")
  })
})

describe("api/enterprise-identity, mcp, system, tools, api-client, auth coverage", () => {
  test("enterprise-identity workspace query and bindEnterpriseIdentity", async () => {
    const urls: string[] = []
    withFetch(async (url) => {
      urls.push(url)
      return jsonResponse({ connections: [] })
    })
    await listPublicEnterpriseConnections("ws 1")
    await listPublicEnterpriseConnections()
    await bindEnterpriseIdentity("tok", "ws-1", "id-1", "u-1")
    await bindEnterpriseIdentity("tok", "ws-1", "id-1", null)
    expect(urls[0]).toContain("workspace_id=ws%201")
    expect(urls[2]).toContain("/identities/id-1/binding")
  })

  test("mcp oauth endpoints", async () => {
    const urls: string[] = []
    withFetch(async (url) => {
      urls.push(url)
      return jsonResponse({ status: "connected" })
    })
    await authorizeMcpOAuth("tok", "ws-1", "srv-1")
    await completeMcpOAuth("tok", "ws-1", "srv-1", "st", "cd")
    await disconnectMcpOAuth("tok", "ws-1", "srv-1")
    expect(urls[0]).toContain("/srv-1/oauth/authorize")
    expect(urls[1]).toContain("/srv-1/oauth/callback")
    expect(urls[2]).toContain("/srv-1/oauth/disconnect")
  })

  test("system pagination limits and multi-page loops", async () => {
    const fullMembers = Array.from({ length: 200 }, (_, i) => ({ user_id: `u-${i}` }))
    withFetch(async () => jsonResponse(fullMembers))
    await expect(listAllWorkspaceMembers("tok", "ws-1")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )

    const fullLogs = Array.from({ length: 200 }, (_, i) => ({ id: `l-${i}` }))
    withFetch(
      async () =>
        new Response(JSON.stringify(fullLogs), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Total-Count": "999999" },
        })
    )
    await expect(listAllAuditLogs("tok")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )
    await expect(listAllWorkspaceAuditLogs("tok", "ws-1")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )
    await expect(listAllSystemLogs("tok")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )

    // Two-page completion for workspace audit logs and system logs
    let wsCalls = 0
    withFetch(async () => {
      wsCalls += 1
      return new Response(JSON.stringify([{ id: `log-${wsCalls}` }]), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Total-Count": "2" },
      })
    })
    const wsLogs = await listAllWorkspaceAuditLogs("tok", "ws-1")
    expect(wsLogs).toHaveLength(2)

    let sysCalls = 0
    withFetch(async () => {
      sysCalls += 1
      return new Response(JSON.stringify([{ id: `sys-${sysCalls}` }]), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Total-Count": "2" },
      })
    })
    const sysLogs = await listAllSystemLogs("tok")
    expect(sysLogs).toHaveLength(2)
  })

  test("tools pagination limits", async () => {
    const fullPage = Array.from({ length: 200 }, (_, i) => ({ id: `t-${i}` }))
    withFetch(async () => jsonResponse(fullPage))
    await expect(listAllTools("tok", "ws-1")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )
    await expect(listAllToolSources("tok", "ws-1")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )
    await expect(listAllToolPermissions("tok", "ws-1", "t-1")).rejects.toThrow(
      "The list exceeds the supported page limit."
    )
  })

  test("api-client 204 non-ok edge and requestText plain text error", async () => {
    withFetch(async () => ({
      ok: false,
      status: 204,
      statusText: "Weird 204",
      text: async () => "",
    }) as unknown as Response)
    await expect(request("/api/v1/weird")).rejects.toThrow("Weird 204")

    withFetch(async () => new Response("plain error body", { status: 500, statusText: "ISE" }))
    await expect(requestText("/api/v1/text")).rejects.toThrow("plain error body")
  })

  test("auth refreshAccessToken uses navigator.locks when present", async () => {
    const originalLocks = globalThis.navigator?.locks
    let lockName = ""
    Object.defineProperty(globalThis.navigator, "locks", {
      configurable: true,
      value: {
        request: async (name: string, _opts: unknown, cb: () => Promise<unknown>) => {
          lockName = name
          return cb()
        },
      },
    })
    withFetch(async () => jsonResponse({ access_token: "fresh" }))
    try {
      const res = await refreshAccessToken()
      expect(lockName).toBe("nexaflow.auth.refresh")
      expect(res.access_token).toBe("fresh")
    } finally {
      Object.defineProperty(globalThis.navigator, "locks", {
        configurable: true,
        value: originalLocks,
      })
    }
  })
})
