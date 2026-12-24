"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"

import { SessionGate } from "@/components/app/session-gate"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { EmbedSession } from "@/lib/api/embed-chat"
import { ApiError, request } from "@/lib/api-client"

type Props = { applicationId: string; origin: string }

export function EmbedLogin({ applicationId, origin }: Props) {
  const { t } = useLanguage()
  const { isAuthenticated, isSessionRestored, mustChangePassword, getToken } =
    useSession()
  const router = useRouter()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!isSessionRestored || mustChangePassword) return
    const opener = window.opener
    try {
      if (!opener || opener.location.pathname !== `/embed/${applicationId}`) {
        throw new Error("Missing chat frame")
      }
    } catch {
      // No session is created when opened by another site or as a standalone tab.
      queueMicrotask(() => setFailed(true))
      return
    }
    if (!isAuthenticated) {
      const next = window.location.pathname + window.location.search
      router.replace(`/login?next=${encodeURIComponent(next)}`)
      return
    }
    const controller = new AbortController()
    function reply(result: { session: EmbedSession } | { status: number }) {
      if (controller.signal.aborted) return
      opener.postMessage(
        { type: "nexaflow:embed-login", applicationId, ...result },
        window.location.origin
      )
    }
    request<EmbedSession>(`/api/v1/embed/${applicationId}/session`, {
      method: "POST",
      token: getToken,
      body: JSON.stringify({ origin }),
      signal: controller.signal,
    }).then(
      (session) => reply({ session }),
      (error) =>
        reply({ status: error instanceof ApiError ? error.status : 503 })
    )
    return () => controller.abort()
  }, [
    applicationId,
    getToken,
    isAuthenticated,
    isSessionRestored,
    mustChangePassword,
    origin,
    router,
  ])

  if (mustChangePassword && isAuthenticated) {
    return <SessionGate>{null}</SessionGate>
  }

  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center text-sm text-muted-foreground">
      <p role="status">
        {failed ? t("无法登录，请允许弹出窗口后重试。") : t("正在加载")}
      </p>
    </main>
  )
}
