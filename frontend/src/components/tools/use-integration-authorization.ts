"use client"

import * as React from "react"

import type { TFunction } from "@/i18n"
import { ApiError, type AccessToken } from "@/lib/api-client"
import {
  authorizeFeishuChat,
  authorizeIntegration,
  type FeishuChatOptions,
  cancelIntegrationAuthorization,
  completeIntegrationAuthorization,
  listIntegrations,
  reauthorizeFeishu,
  type InstallStage,
  type Integration,
  type IntegrationAuthorization,
  type CliIntegrationProvider,
} from "@/lib/api/integrations"
import { useEventCallback } from "@/lib/use-event-callback"

import {
  showIntegrationLoading,
  type InstallProgress,
} from "./integration-loading"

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
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  timeout?: ReturnType<typeof setTimeout>
  state?: string
  cancelled?: boolean
}

function close(attempt: Attempt) {
  clearTimeout(attempt.timer)
  clearTimeout(attempt.timeout)
  attempt.controller.abort()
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

// Each card mounts its own hook under a user/workspace key. A chat also binds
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
  const [authorization, setAuthorization] = React.useState<
    (Authorization & { expiresAt: number }) | null
  >(null)
  const [progress, setProgress] = React.useState<InstallProgress | null>(null)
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
    setProgress(null)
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
    const attempt: Attempt = { popup: null, controller: new AbortController() }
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
      const entries = await listIntegrations(
        token,
        workspaceId,
        attempt.controller.signal
      )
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
      clearTimeout(attempt.timeout)
      attempt.state = step.state
      const deadline = Date.now() + (step.expires_in ?? 300) * 1000
      setProgress(null)
      setAuthorization({ ...step, provider, expiresAt: deadline })
      try {
        if (attempt.popup && !attempt.popup.closed) {
          attempt.popup.location.href = step.authorization_url
          if (advance) attempt.popup.focus()
        }
      } catch {
        // The provider may isolate its window. Keep a manual link available.
        attempt.popup = null
      }

      const expired = () =>
        new Error(
          t(
            reauthorizing || chat
              ? "重新授权超时，请重试。"
              : "授权已超时，请重新安装。"
          )
        )
      const { signal } = attempt.controller
      async function checkInstallation(reason: unknown) {
        if (signal.aborted) return
        // The tab may have slept through a completed callback. Only the
        // catalog can use saved status. Chat and renewals need the exact grant.
        if (inChat || action !== "install") return failed(reason)
        clearTimeout(attempt.timer)
        clearTimeout(attempt.timeout)
        attempt.controller.abort()
        attempt.controller = new AbortController()
        setProgress("confirming")
        attempt.timeout = setTimeout(() => failed(reason), 10_000)
        const entry = await readStatus().catch(() => null)
        if (current.current !== attempt) return
        if (entry?.status === "connected") complete(entry)
        else failed(reason)
      }
      // The deadline must also stop a poll whose HTTP response never arrives.
      attempt.timeout = setTimeout(
        () => void checkInstallation(expired()),
        Math.max(0, deadline - Date.now())
      )
      let failures = 0
      function schedule() {
        attempt.timer = setTimeout(
          () => void poll(),
          Math.max(5, step.poll_seconds) * 1000
        )
      }
      async function poll() {
        if (signal.aborted) return
        if (Date.now() >= deadline) return checkInstallation(expired())
        const checking = setTimeout(() => {
          if (!signal.aborted) setProgress("confirming")
        }, 800)
        const timeout = AbortSignal.timeout(45_000)
        try {
          // Only the redirect callback page receives Dida's authorization code.
          const result = await completeIntegrationAuthorization(
            token,
            workspaceId,
            provider,
            { state: step.state },
            AbortSignal.any([signal, timeout])
          )
          if (signal.aborted) return
          failures = 0
          setProgress(null)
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
          if (signal.aborted) return
          // A lost response may follow a committed login. Recheck only the
          // same state, never resubmit a code or start another installation.
          if (
            timeout.aborted ||
            error instanceof TypeError ||
            (error instanceof ApiError &&
              ([408, 504].includes(error.status) ||
                ([502, 503].includes(error.status) &&
                  (!error.message || error.message.startsWith("<")))))
          ) {
            if (++failures > 3)
              return checkInstallation(
                new ApiError(502, "Integration response was unavailable.")
              )
            setProgress("reconnecting")
            schedule()
            return
          }
          failed(error)
        } finally {
          clearTimeout(checking)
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
      let showStage: ((stage: InstallStage) => void) | undefined
      if (provider !== "github" && provider !== "notion") {
        attempt.popup = window.open("about:blank", "_blank")
        if (attempt.popup)
          showStage = showIntegrationLoading(
            attempt.popup,
            provider,
            t,
            reauthorizing
          )
        // Feishu navigates this window twice, across different origins.
        if (attempt.popup && provider !== "feishu") attempt.popup.opener = null
      }
      // Includes bounded sandbox admission, cold installation and CLI login startup.
      attempt.timeout = setTimeout(
        () => failed(new Error(t("安装准备超时，请重试。"))),
        270_000
      )
      function onStage(stage: InstallStage) {
        if (current.current !== attempt) return
        showStage?.(stage)
        setProgress(stage)
      }
      const step = chat
        ? await authorizeFeishuChat(token, workspaceId, chat)
        : reauthorizing
          ? await reauthorizeFeishu(
              token,
              workspaceId,
              attempt.controller.signal
            )
          : await authorizeIntegration(
              token,
              workspaceId,
              provider,
              inChat ? undefined : attempt.controller.signal,
              inChat ? undefined : onStage
            )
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

  return { start, cancel, authorization, progress }
}
