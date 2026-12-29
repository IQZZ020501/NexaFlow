"use client"

import * as React from "react"

import type { TFunction } from "@/i18n"
import type { AccessToken } from "@/lib/api-client"
import {
  authorizeFeishuChat,
  authorizeIntegration,
  type FeishuChatOptions,
  cancelIntegrationAuthorization,
  completeIntegrationAuthorization,
  listIntegrations,
  reauthorizeFeishu,
  type Integration,
  type IntegrationAuthorization,
  type CliIntegrationProvider,
} from "@/lib/api/integrations"
import { useEventCallback } from "@/lib/use-event-callback"

import { showIntegrationLoading } from "./integration-loading"

type Authorization = IntegrationAuthorization & {
  provider: CliIntegrationProvider
}

// The Feishu app registration flow must keep its popup for a second
// navigation. Only let a verified platform origin retain window.opener.
const authOrigins: Record<CliIntegrationProvider, string[]> = {
  dida: ["https://dida365.com"],
  feishu: [
    "https://open.feishu.cn",
    "https://accounts.feishu.cn",
    "https://open.larksuite.com",
    "https://accounts.larksuite.com",
  ],
  tencent_meeting: ["https://meeting.tencent.com"],
  github: ["https://github.com"],
  notion: ["https://app.notion.com"],
}

function validAuthorization(
  provider: CliIntegrationProvider,
  step: IntegrationAuthorization
) {
  try {
    const url = new URL(step.authorization_url)
    if (
      !authOrigins[provider].includes(url.origin) ||
      url.username ||
      url.password ||
      !step.state ||
      step.mode !== (provider === "dida" ? "redirect" : "device")
    )
      return false
    if (provider === "github")
      return (
        step.authorization_url === "https://github.com/login/device" &&
        typeof step.user_code === "string" &&
        /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(step.user_code)
      )
    if (provider === "notion")
      return (
        typeof step.user_code === "string" &&
        /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(step.user_code) &&
        step.authorization_url ===
          `https://app.notion.com/workers/cli-login?verificationCode=${step.user_code}`
      )
    return true
  } catch {
    return false
  }
}

type Attempt = {
  popup: Window | null
  timer?: ReturnType<typeof setTimeout>
  state?: string
  cancelled?: boolean
}

function close(attempt: Attempt) {
  clearTimeout(attempt.timer)
  attempt.popup?.close()
  attempt.popup = null
}

export function authorizationInstructions(
  { provider, phase }: Authorization,
  t: TFunction
) {
  if (provider === "github")
    return t(
      "复制一次性代码，点击「前往授权」后仅在 GitHub 输入。GitHub CLI 申请的权限可能超出本集成提供的操作范围，请核对后再授权。"
    )
  if (provider === "notion")
    return t(
      "点击「前往授权」，核对 Notion 页面上的代码与下方代码。仅在两者一致时批准，无需输入代码。"
    )
  return t(
    phase === "application"
      ? "请在飞书或 Lark 页面创建个人应用，完成后继续授权你的账号。无需填写应用凭据。"
      : phase === "login"
        ? "个人应用已创建，请继续登录飞书或 Lark 并授权个人数据访问。不支持豆包账号。"
        : "请在平台页面登录并确认授权，完成后会自动更新安装状态。"
  )
}

// Both callers mount this hook under a user/workspace key. A chat also binds
// it to one pending question and keeps the conversation open during OAuth.
export function useIntegrationAuthorization({
  token,
  workspaceId,
  inChat = false,
  onConnected,
  onError,
  t,
}: {
  token: AccessToken
  workspaceId: string
  inChat?: boolean
  onConnected: (integration: Integration) => void
  onError: (error: unknown) => void
  t: TFunction
}) {
  const current = React.useRef<Attempt | null>(null)
  const cancelling = React.useRef<Attempt | null>(null)
  const [authorization, setAuthorization] =
    React.useState<Authorization | null>(null)
  const connected = useEventCallback(onConnected)
  const report = useEventCallback(onError)

  React.useLayoutEffect(() => {
    return () => {
      if (current.current) close(current.current)
      current.current = null
      cancelling.current = null
    }
  }, [token, workspaceId])

  function reset() {
    if (current.current) close(current.current)
    current.current = null
    setAuthorization(null)
  }

  function cancel(provider: CliIntegrationProvider) {
    const attempt = current.current
    if (!attempt) return
    attempt.cancelled = true
    cancelling.current = attempt
    reset()
    if (attempt.state)
      void cancelIntegrationAuthorization(
        token,
        workspaceId,
        provider,
        attempt.state
      ).catch((error) => {
        if (cancelling.current === attempt) report(error)
      })
  }

  async function start(
    provider: CliIntegrationProvider,
    action: "install" | "reauthorize" | FeishuChatOptions = "install"
  ) {
    if (current.current) return
    const chat =
      !inChat && provider === "feishu" && typeof action === "object"
        ? action
        : null
    const reauthorizing =
      !inChat && provider === "feishu" && action === "reauthorize"
    const attempt: Attempt = { popup: null }
    cancelling.current = null
    current.current = attempt

    function failed(error: unknown) {
      if (current.current !== attempt) return
      reset()
      report(error)
    }

    function complete(result: Integration) {
      reset()
      connected(result)
    }

    async function readStatus() {
      const entries = await listIntegrations(token, workspaceId)
      const entry = entries.find((item) => item.provider === provider)
      if (!entry?.configured)
        throw new Error(
          t("安装、更新和运行集成需要 OpenSandbox，请联系管理员启用。")
        )
      return entry
    }

    function invalidAuthorization() {
      return new Error(
        t(
          reauthorizing || chat
            ? "平台返回的授权信息无效，请重试。"
            : "平台返回的授权信息无效，请重新安装。"
        )
      )
    }

    function showStep(step: IntegrationAuthorization, advance = false) {
      if (
        !validAuthorization(provider, step) ||
        (reauthorizing && step.phase !== "login") ||
        Boolean(chat) !== (step.phase === "chat") ||
        (advance && step.state !== attempt.state)
      )
        throw invalidAuthorization()
      if (!inChat && step.mode === "redirect") {
        window.location.assign(step.authorization_url)
        return
      }
      attempt.state = step.state
      setAuthorization({ ...step, provider })
      try {
        if (attempt.popup && !attempt.popup.closed) {
          attempt.popup.location.href = step.authorization_url
          if (advance) attempt.popup.focus()
        }
      } catch {
        // The provider may isolate its window. Keep a manual link available.
        attempt.popup = null
      }

      const deadline = Date.now() + (step.expires_in ?? 300) * 1000
      function schedule() {
        attempt.timer = setTimeout(
          () => void poll(),
          Math.max(5, step.poll_seconds) * 1000
        )
      }
      async function poll() {
        try {
          if (Date.now() >= deadline)
            throw new Error(
              t(
                reauthorizing || chat
                  ? "重新授权超时，请重试。"
                  : "授权已超时，请重新安装。"
              )
            )
          // Only the redirect callback page receives Dida's authorization code.
          const result = await completeIntegrationAuthorization(
            token,
            workspaceId,
            provider,
            { state: step.state }
          )
          if (current.current !== attempt) return
          if (result.provider !== provider) throw invalidAuthorization()
          if (result.authorization) showStep(result.authorization, true)
          // A pending reauthorization leaves the previous connection active.
          else if (
            result.status === "connected" &&
            !result.authorization_pending
          )
            complete(result)
          else schedule()
        } catch (error) {
          failed(error)
        }
      }
      schedule()
    }

    try {
      if (inChat) {
        const entry = await readStatus()
        if (current.current !== attempt) return
        if (entry.status === "connected") {
          complete(entry)
          return
        }
      }
      // Reserve the popup before a potentially cold install. Chat checks the
      // account first, and always has a manual link when activation has expired.
      // GitHub and Notion users must see the code before opening the link.
      if (
        provider !== "github" &&
        provider !== "notion" &&
        (inChat || provider !== "dida")
      ) {
        attempt.popup = window.open("about:blank", "_blank")
        if (attempt.popup)
          showIntegrationLoading(attempt.popup, provider, t, reauthorizing)
        // Feishu navigates this window twice, across different origins.
        if (attempt.popup && provider !== "feishu") attempt.popup.opener = null
      }
      const step = chat
        ? await authorizeFeishuChat(token, workspaceId, chat)
        : reauthorizing
          ? await reauthorizeFeishu(token, workspaceId)
          : await authorizeIntegration(token, workspaceId, provider)
      if (attempt.cancelled) {
        await cancelIntegrationAuthorization(
          token,
          workspaceId,
          provider,
          step.state
        )
        return
      }
      if (current.current === attempt) showStep(step)
    } catch (error) {
      failed(error)
    }
  }

  return { start, cancel, authorization }
}
