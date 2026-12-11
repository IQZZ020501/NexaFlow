import { describe, expect, test } from "bun:test"

import {
  buildMcpServerCreatePayload,
  isPrivateMcpUrl,
  type McpForm,
} from "@/components/tools/mcp-form"

function form(overrides: Partial<McpForm> = {}): McpForm {
  return {
    name: "Release tools",
    transport: "streamable_http",
    url: "https://mcp.example.com/mcp",
    bearerToken: "secret",
    ...overrides,
  }
}

describe("MCP registration payloads", () => {
  test("applies IPv4 private-network rules to mapped IPv6 addresses", () => {
    expect(isPrivateMcpUrl("http://[::ffff:127.0.0.1]/mcp")).toBe(true)
    expect(isPrivateMcpUrl("http://[::ffff:8.8.8.8]/mcp")).toBe(false)
  })

  test("keeps remote credentials only for HTTP transports", () => {
    expect(buildMcpServerCreatePayload(form())).toEqual({
      name: "Release tools",
      transport: "streamable_http",
      url: "https://mcp.example.com/mcp",
      bearer_token: "secret",
    })
    expect(
      buildMcpServerCreatePayload(
        form({ transport: "sse", url: "https://mcp.example.com/sse/" })
      )
    ).toEqual({
      name: "Release tools",
      transport: "sse",
      url: "https://mcp.example.com/sse/",
      bearer_token: "secret",
    })
  })

  test("rejects incomplete fields", () => {
    expect(buildMcpServerCreatePayload(form({ name: "   " }))).toBeNull()
    expect(buildMcpServerCreatePayload(form({ url: "" }))).toBeNull()
    expect(buildMcpServerCreatePayload(form({ transport: "sse", url: "   " }))).toBeNull()
  })
})
