import { afterEach, describe, expect, test } from "bun:test"

import {
  ApiError,
  bindApiSession,
  request,
  requestPage,
  requestText,
} from "../src/lib/api-client"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("api client", () => {
  test("adds auth headers and returns API error details", async () => {
    let headers = new Headers()
    let credentials: RequestCredentials | undefined

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      headers = new Headers(init?.headers)
      credentials = init?.credentials
      return new Response(JSON.stringify({ detail: "Invalid request." }), {
        status: 400,
        statusText: "Bad Request",
      })
    }) as unknown as typeof fetch

    try {
      await request("/users", {
        method: "POST",
        token: "test-token",
        body: JSON.stringify({ username: "ada" }),
      })
      throw new Error("request should fail")
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(400)
      expect((error as ApiError).message).toBe("Invalid request.")
    }

    expect(headers.get("Authorization")).toBe("Bearer test-token")
    expect(headers.get("Content-Type")).toBe("application/json")
    expect(credentials).toBe("include")
  })

  test("returns undefined for empty success responses", async () => {
    globalThis.fetch = (async () =>
      new Response(null, { status: 204 })) as unknown as typeof fetch

    expect(await request("/users/1", { method: "DELETE" })).toBeUndefined()
  })

  test("retains validation field locations without retaining submitted values", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          detail: [
            {
              loc: ["body", "name"],
              msg: "String should have at most 120 characters",
              input: "private input",
            },
          ],
        }),
        { status: 422 }
      )) as unknown as typeof fetch
    try {
      await request("/knowledge-bases")
      throw new Error("request should fail")
    } catch (error) {
      expect((error as ApiError).validationIssues).toEqual([
        {
          loc: ["body", "name"],
          msg: "String should have at most 120 characters",
        },
      ])
    }
  })

  test("preserves plain-text error responses as API errors", async () => {
    globalThis.fetch = (async () =>
      new Response("upstream unavailable", {
        status: 502,
        statusText: "Bad Gateway",
      })) as unknown as typeof fetch

    try {
      await request("/users")
      throw new Error("request should fail")
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(502)
      expect((error as ApiError).message).toBe("upstream unavailable")
    }
  })

  test("shares one refresh across parallel 401s and reuses it for a late 401", async () => {
    let token = "old"
    const getToken = () => token
    const renewStarted = Promise.withResolvers<void>()
    const renewFinished = Promise.withResolvers<void>()
    const late = Promise.withResolvers<Response>()
    let refreshes = 0
    const session = bindApiSession(getToken, async () => {
      refreshes++
      renewStarted.resolve()
      await renewFinished.promise
      token = "new"
    })
    const requests: Array<[string, string | null, string | undefined]> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      const auth = new Headers(init?.headers).get("Authorization")
      requests.push([path, auth, init?.body as string | undefined])
      if (auth === "Bearer old") {
        return path === "/late" ? late.promise : new Response(null, { status: 401 })
      }
      if (path === "/list") {
        return new Response(JSON.stringify([1]), { headers: { "X-Total-Count": "3" } })
      }
      return new Response(path === "/late" ? "late success" : '{"saved":true}')
    }) as typeof fetch

    try {
      const write = request("/write", { token: getToken, method: "POST", body: '{"x":1}' })
      const list = requestPage<number>("/list", { token })
      const delayed = requestText("/late", { token: getToken })
      await renewStarted.promise
      renewFinished.resolve()
      expect(await write).toEqual({ saved: true })
      expect(await list).toEqual({ items: [1], total: 3 })
      late.resolve(new Response(null, { status: 401 }))
      expect(await delayed).toBe("late success")
      expect(refreshes).toBe(1)
      expect(requests.filter(([path]) => path === "/write")).toEqual([
        ["/write", "Bearer old", '{"x":1}'],
        ["/write", "Bearer new", '{"x":1}'],
      ])
    } finally {
      session.dispose()
    }
  })

  test("retries a protected request once and leaves anonymous 401s alone", async () => {
    const getToken = () => "session"
    let refreshes = 0
    let calls = 0
    const session = bindApiSession(getToken, async () => {
      refreshes++
    })
    globalThis.fetch = (async () => {
      calls++
      return new Response('{"detail":"Denied"}', { status: 401 })
    }) as unknown as typeof fetch
    try {
      await expect(request("/public")).rejects.toThrow("Denied")
      await expect(request("/me", { token: getToken })).rejects.toThrow("Denied")
      expect(calls).toBe(3)
      expect(refreshes).toBe(1)
    } finally {
      session.dispose()
    }
  })

  test("does not replay a pending 401 after the session changes", async () => {
    const renewStarted = Promise.withResolvers<AbortSignal>()
    const renewFinished = Promise.withResolvers<void>()
    let active = true
    const getToken = () => (active ? "account-1" : "")
    const original = bindApiSession(getToken, async (signal) => {
      renewStarted.resolve(signal)
      await renewFinished.promise
    })
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return new Response(null, { status: 401 })
    }) as unknown as typeof fetch

    const pending = request("/private", { token: getToken })
    const renewalSignal = await renewStarted.promise
    active = false
    original.dispose()
    expect(renewalSignal.aborted).toBe(true)
    const next = bindApiSession(() => "account-2", async () => undefined)
    try {
      renewFinished.resolve()
      await expect(pending).rejects.toBeInstanceOf(ApiError)
      await expect(request("/private", { token: getToken })).rejects.toBeInstanceOf(ApiError)
      expect(calls).toBe(1)
    } finally {
      next.dispose()
    }
  })
})
