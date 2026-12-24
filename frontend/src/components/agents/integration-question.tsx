"use client"

import * as React from "react"
import { LoaderCircleIcon, PlugIcon } from "lucide-react"
import { IntegrationDeviceCode } from "@/components/tools/integration-device-code"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "@/components/tools/use-integration-authorization"
import { Button } from "@/components/ui/button"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import type { AccessToken } from "@/lib/api-client"
import type {
  CliIntegrationProvider,
  IntegrationProvider,
} from "@/lib/api/integrations"
import { getErrorMessage } from "@/lib/errors"
import { integrationCatalog, integrationName } from "@/lib/integrations"

type Props = {
  workspaceId: string
  provider: IntegrationProvider
  onSubmit: (decision: "connect" | "cancel") => Promise<void>
  t: TFunction
}

export function IntegrationQuestion({
  ownerId,
  ...props
}: Props & { ownerId: string }) {
  const { me, getToken, isAuthenticated, selectedWorkspaceId } = useSession()
  if (
    !isAuthenticated ||
    me?.user.id !== ownerId ||
    selectedWorkspaceId !== props.workspaceId ||
    props.provider === "mailbox" ||
    !integrationCatalog.some((entry) => entry.provider === props.provider)
  )
    return null
  return <ConsentCard {...props} provider={props.provider} token={getToken} />
}

function ConsentCard({
  provider,
  workspaceId,
  token,
  onSubmit,
  t,
}: Props & { provider: CliIntegrationProvider; token: AccessToken }) {
  const [busy, setBusy] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState("")
  const submittingRef = React.useRef(false)
  const { start, cancel, authorization } = useIntegrationAuthorization({
    workspaceId,
    token,
    inChat: true,
    t,
    onConnected: () => void submit("connect"),
    onError(error) {
      setBusy(false)
      setError(getErrorMessage(error, t))
    },
  })

  async function submit(decision: "connect" | "cancel") {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    if (decision === "cancel") cancel(provider)
    try {
      await onSubmit(decision)
    } finally {
      setBusy(false)
      setSubmitting(false)
      submittingRef.current = false
    }
  }

  const title = t("允许本次任务使用{name}吗？", {
    name: t(integrationName(provider)),
  })
  return (
    <section
      aria-label={title}
      className="mb-3 max-w-lg space-y-3 rounded-xl border bg-card p-4 text-sm text-card-foreground"
    >
      <h3 className="flex items-center gap-2 font-medium">
        <PlugIcon aria-hidden="true" className="size-4 shrink-0" />
        {title}
      </h3>
      <p className="text-muted-foreground">
        {t(
          provider === "github"
            ? "如需登录，请使用页面显示的一次性代码。集成会保留在当前工作空间的个人账号下。"
            : provider === "notion"
              ? "请使用 Notion 工作区正式成员账号登录。集成会保留在当前工作空间的个人账号下。"
              : "如需安装或登录，将打开授权页面。集成会保留在当前工作空间的个人账号下。"
        )}
      </p>
      <p className="text-muted-foreground">
        {t(
          "本次授权仅对当前任务生效。若 Agent 已绑定此集成，只能使用已绑定的操作。工具调用仍遵循本次对话的审批设置。"
        )}
      </p>
      {authorization && (
        <p className="text-muted-foreground">
          {authorizationInstructions(authorization, t)}
        </p>
      )}
      <IntegrationDeviceCode
        provider={provider}
        code={authorization?.user_code}
        t={t}
      />
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {busy && !submitting && (
        <p
          role="status"
          className="flex items-center gap-2 text-muted-foreground"
        >
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {t(authorization ? "等待平台授权" : "正在安装并验证 CLI…")}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={submitting}
          onClick={() => void submit("cancel")}
        >
          {t("跳过并继续")}
        </Button>
        {authorization ? (
          <Button size="sm" asChild>
            <a
              href={authorization.authorization_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("前往授权")}
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={busy || submitting}
            onClick={() => {
              setBusy(true)
              setError("")
              void start(provider)
            }}
          >
            {t("允许并继续")}
          </Button>
        )}
      </div>
    </section>
  )
}
