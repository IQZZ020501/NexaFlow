"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"

import { EmbedConversation } from "@/components/apps/embed-conversation"
import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import {
  getEmbedPolicy,
  startAnonymousEmbedSession,
  type EmbedPolicy,
  type EmbedSession,
} from "@/lib/api/embed-chat"
import { ApiError } from "@/lib/api-client"
import { embedForeground } from "@/lib/embed-color"
import { authorizeEmbed } from "@/lib/embed-login"
import { getErrorMessage } from "@/lib/errors"
import { useMediaQuery } from "@/lib/use-media-query"

type EmbedChatProps = {
  applicationId: string
  theme: "auto" | "light" | "dark"
  color: string
}

export function EmbedChat({ applicationId, theme, color }: EmbedChatProps) {
  const [attempt, setAttempt] = React.useState(0)
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)")
  React.useEffect(() => {
    // Apply the snippet's theme inside this frame without changing the user's preferences.
    const root = document.documentElement
    const dark = root.classList.contains("dark")
    root.classList.toggle(
      "dark",
      theme === "dark" || (theme === "auto" && systemDark)
    )
    return () => {
      root.classList.toggle("dark", dark)
    }
  }, [theme, systemDark])

  return (
    <main
      data-palette="neutral"
      className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-sm text-foreground"
      style={
        {
          "--primary": color,
          "--primary-foreground": embedForeground(color),
        } as React.CSSProperties
      }
    >
      <EmbedConnection
        key={`${applicationId}:${attempt}`}
        applicationId={applicationId}
        retry={() => setAttempt((value) => value + 1)}
      />
    </main>
  )
}

type Connection =
  | { state: "loading" | "unavailable" | "expired" }
  | {
      state: "login"
      origin: string
      policy: EmbedPolicy
      pending?: boolean
      error?: string
    }
  | { state: "ready"; policy: EmbedPolicy; session: EmbedSession }

function EmbedConnection({
  applicationId,
  retry,
}: {
  applicationId: string
  retry: () => void
}) {
  const { t } = useLanguage()
  const [connection, setConnection] = React.useState<Connection>({
    state: "loading",
  })
  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function connect() {
      if (window === window.top || !document.referrer) {
        setConnection({ state: "unavailable" })
        return
      }
      const origin = new URL(document.referrer).origin
      const policy = await getEmbedPolicy(applicationId, origin, signal)
      if (signal.aborted) return
      if (!policy.allowed_origins.includes(origin)) {
        setConnection({ state: "unavailable" })
      } else if (policy.access_mode === "login") {
        setConnection({ state: "login", origin, policy })
      } else {
        const session = await startAnonymousEmbedSession(
          applicationId,
          origin,
          signal
        )
        if (!signal.aborted) setConnection({ state: "ready", session, policy })
      }
    }
    void connect().catch(() => {
      if (!signal.aborted) setConnection({ state: "unavailable" })
    })
    return () => controller.abort()
  }, [applicationId])

  async function login() {
    if (connection.state !== "login" || connection.pending) return
    setConnection({ ...connection, pending: true, error: undefined })
    try {
      const session = await authorizeEmbed(applicationId, connection.origin)
      setConnection({ state: "ready", session, policy: connection.policy })
    } catch (error) {
      setConnection({
        ...connection,
        error:
          error instanceof ApiError
            ? getErrorMessage(error, t)
            : t("无法登录，请允许弹出窗口后重试。"),
      })
    }
  }

  if (connection.state === "ready") {
    return (
      <EmbedConversation
        applicationId={applicationId}
        policy={connection.policy}
        session={connection.session}
        onExpired={() => setConnection({ state: "expired" })}
      />
    )
  }
  return (
    <div className="m-auto grid justify-items-center gap-3 p-4 text-center">
      {connection.state === "loading" ? (
        <p role="status">{t("正在加载")}</p>
      ) : connection.state === "login" ? (
        <>
          <p>{t("请登录后开始对话。")}</p>
          {connection.error && (
            <p role="alert" className="text-destructive">
              {connection.error}
            </p>
          )}
          <Button disabled={connection.pending} onClick={() => void login()}>
            {connection.pending && (
              <LoaderCircleIcon className="animate-spin" />
            )}
            {t("登录")}
          </Button>
        </>
      ) : (
        <>
          <p role="alert">
            {t(
              connection.state === "expired"
                ? "当前会话已失效，请重新连接。"
                : "无法在此网站打开对话，请检查嵌入设置。"
            )}
          </p>
          <Button variant="outline" onClick={retry}>
            {t("重试")}
          </Button>
        </>
      )}
    </div>
  )
}
