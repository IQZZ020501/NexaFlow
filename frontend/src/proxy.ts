import { NextResponse, type NextRequest } from "next/server"

import { hostCsp } from "@/lib/host-csp"

export const config = { matcher: "/embed/:id" }

/** Accept exactly one browser origin. Never reflect raw referrer text into CSP. */
async function parentOrigin(request: NextRequest) {
  const match = /^\/embed\/([a-z0-9_-]{1,128})\/?$/i.exec(
    request.nextUrl.pathname
  )
  const referrer = request.headers.get("referer")
  if (!match || !referrer) return null
  try {
    const { origin } = new URL(referrer)
    if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)) return null
    const endpoint = new URL(
      `/api/v1/embed/${match[1]}/policy`,
      process.env.NEXAFLOW_API_PROXY ?? "http://127.0.0.1:8000"
    )
    endpoint.searchParams.set("origin", origin)
    const response = await fetch(endpoint, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const policy = await response.json()
    if (policy.enabled === true && policy.allowed_origins?.[0] === origin) {
      return origin
    }
  } catch {
    // A missing policy, malformed referrer or unavailable backend denies framing.
  }
  return null
}

export async function proxy(request: NextRequest) {
  const origin = await parentOrigin(request)
  const response = NextResponse.next()
  response.headers.set("Content-Security-Policy", hostCsp(origin ?? "'none'"))
  response.headers.set("Cache-Control", "private, no-store")
  return response
}
