import { afterEach, describe, expect, mock, test } from "bun:test"

import { createUuid } from "@/lib/uuid"
import { createWorkflowEdge, createWorkflowNode } from "@/lib/workflows/graph"

const originalRandomUUID = Object.getOwnPropertyDescriptor(crypto, "randomUUID")
const originalGetRandomValues = Object.getOwnPropertyDescriptor(
  crypto,
  "getRandomValues"
)
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => {
  for (const [name, descriptor] of [
    ["randomUUID", originalRandomUUID],
    ["getRandomValues", originalGetRandomValues],
  ] as const) {
    if (descriptor) {
      Object.defineProperty(crypto, name, descriptor)
    } else {
      Reflect.deleteProperty(crypto, name)
    }
  }
})

function disableNativeRandomUUID() {
  Object.defineProperty(crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  })
}

describe("createUuid", () => {
  test("uses the native UUID generator when available", () => {
    const uuid = "01234567-89ab-4cde-8fab-0123456789ab"
    const nativeRandomUUID = mock(() => uuid)
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: nativeRandomUUID,
    })

    expect(createUuid()).toBe(uuid)
    expect(nativeRandomUUID).toHaveBeenCalledTimes(1)
  })

  test.each([
    [0, "00000000-0000-4000-8000-000000000000"],
    [255, "ffffffff-ffff-4fff-bfff-ffffffffffff"],
  ] as const)(
    "sets UUID v4 version and variant bits for random byte %i",
    (byte, expected) => {
      disableNativeRandomUUID()
      Object.defineProperty(crypto, "getRandomValues", {
        configurable: true,
        value: (bytes: Uint8Array) => bytes.fill(byte),
      })

      expect(createUuid()).toBe(expected)
    }
  )

  test("generates distinct valid UUIDs without native randomUUID", () => {
    disableNativeRandomUUID()
    const uuids = Array.from({ length: 100 }, () => createUuid())

    for (const uuid of uuids) expect(uuid).toMatch(uuidV4)
    expect(new Set(uuids).size).toBe(uuids.length)
  })

  test("creates workflow conditions and edges without native randomUUID", () => {
    disableNativeRandomUUID()
    const node = createWorkflowNode("condition", "Condition", 0)
    const edge = createWorkflowEdge("start", node.id)
    const branches = node.data.config.branch as Array<{ id: string }>

    expect(node.id).toMatch(/^condition-[0-9a-f]{8}$/)
    expect(edge).toMatchObject({ source: "start", target: node.id })
    expect(edge.id).toMatch(/^edge-[0-9a-f]{8}-[0-9a-f]{3}$/)
    expect(branches).toHaveLength(3)
    for (const branch of branches) expect(branch.id).toMatch(/^[0-9a-f]{12}$/)
    expect(new Set(branches.map((branch) => branch.id)).size).toBe(3)
  })
})
