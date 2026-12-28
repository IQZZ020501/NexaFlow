"use client"

import * as React from "react"
import { LoaderCircleIcon, PlugIcon } from "lucide-react"
import { IntegrationDeviceCode } from "@/components/tools/integration-device-code"
import { MailboxDialog } from "@/components/tools/mailbox-dialog"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "@/components/tools/use-integration-authorization"
import { Button } from "@/components/ui/button"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import type { AccessToken } from "@/lib/api-client"
import {
  listIntegrations,
  type Integration,
  type IntegrationProvider,
} from "@/lib/api/integrations"
import { displayWorkspaceName, hasWorkspaceMembership } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import {
  integrationCatalog,
  integrationName,
  integrationToolName,
} from "@/lib/integrations"

type Props = {
  workspaceId: string
  provider: IntegrationProvider
  operations?: string[]
  onSubmit: (
    decision: "connect" | "cancel",
    generation?: number
  ) => Promise<void>
  t: TFunction
}

export function IntegrationQuestion({
  ownerId,
  inConsole,
  ...props
}: Props & { ownerId: string; inConsole: boolean }) {
  const { me, getToken, isAuthenticated, selectedWorkspaceId, workspaces } =
    useSession()
  const workspace = workspaces.find((item) => item.id === props.workspaceId)
  if (
    !isAuthenticated ||
    me?.user.id !== ownerId ||
    (inConsole && selectedWorkspaceId !== props.workspaceId) ||
    !hasWorkspaceMembership(me, props.workspaceId) ||
    workspace?.status !== "active" ||
    !integrationCatalog.some((entry) => entry.provider === props.provider)
  )
    return null
  return (
    <ConsentCard
      {...props}
      workspaceName={displayWorkspaceName(workspace, props.t)}
      token={getToken}
    />
  )
}

function ConsentCard({
  provider,
  operations,
  workspaceId,
  workspaceName,
  token,
  onSubmit,
  t,
}: Props & { workspaceName: string; token: AccessToken }) {
  const [busy, setBusy] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState("")
  const [revision, refresh] = React.useReducer((value) => value + 1, 0)
  const submittingRef = React.useRef(false)
  const { start, cancel, authorization } = useIntegrationAuthorization({
    workspaceId,
    token,
    inChat: true,
    t,
    onConnected: (entry) => void submit("connect", entry),
    onError(error) {
      setBusy(false)
      setError(getErrorMessage(error, t))
    },
  })

  async function submit(decision: "connect" | "cancel", entry?: Integration) {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setError("")
    if (decision === "cancel" && provider !== "mailbox") cancel(provider)
    try {
      if (decision === "connect" && operations?.length) {
        if (
          entry?.status !== "connected" ||
          entry.provider !== provider ||
          entry.generation == null
        ) {
          setError(t("集成连接已变更，请重新确认账号。"))
          refresh()
          return
        }
        await onSubmit(decision, entry.generation)
      } else {
        await onSubmit(decision)
      }
    } catch (reason) {
      setError(getErrorMessage(reason, t))
      refresh()
    } finally {
      setBusy(false)
      setSubmitting(false)
      submittingRef.current = false
    }
  }

  const title = t(
    operations?.length
      ? "允许此 Agent 使用你的{name}吗？"
      : "允许本次任务使用{name}吗？",
    { name: t(integrationName(provider)) }
  )
  return (
    <section
      aria-label={title}
      className="mb-3 max-w-lg space-y-3 rounded-xl border bg-card p-4 text-sm text-card-foreground"
    >
      <h3 className="flex items-center gap-2 font-medium">
        <PlugIcon aria-hidden="true" className="size-4 shrink-0" />
        {title}
      </h3>
      {operations?.length ? (
        <>
          <p className="wrap-anywhere text-muted-foreground">
            {t(
              "允许后，此 Agent 可在「{workspace}」的对话和你的个人定时任务中使用你的账号执行以下操作。",
              {
                workspace: workspaceName,
              }
            )}
          </p>
          <ul className="max-h-40 list-disc overflow-auto pl-5 leading-6 wrap-anywhere">
            {operations.map((operation) => (
              <li key={operation}>
                {integrationToolName(`${provider}_${operation}`, t) ??
                  operation}
              </li>
            ))}
          </ul>
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              provider === "mailbox"
                ? "邮件和附件可能发送给模型处理。发送或修改邮件仍需你逐次批准。"
                : "此 Agent 后续可在上述范围内使用你的账号，工具调用仍遵循对话的审批设置。"
            )}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">
          {t(
            "本次授权仅对当前任务生效。若 Agent 已绑定此集成，只能使用已绑定的操作。工具调用仍遵循本次对话的审批设置。"
          )}
        </p>
      )}
      {provider !== "mailbox" && (
        <p className="text-muted-foreground">
          {t(
            provider === "github"
              ? "如需登录，请使用页面显示的一次性代码。集成会保留在当前工作空间的个人账号下。"
              : provider === "notion"
                ? "请使用 Notion 工作区正式成员账号登录。集成会保留在当前工作空间的个人账号下。"
                : "如需安装或登录，将打开授权页面。集成会保留在当前工作空间的个人账号下。"
          )}
        </p>
      )}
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
        {provider === "mailbox" ? (
          <MailboxConsent
            key={revision}
            workspaceId={workspaceId}
            token={token}
            submitting={submitting}
            onAllow={(entry) => void submit("connect", entry)}
            t={t}
          />
        ) : authorization ? (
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

function MailboxConsent({
  workspaceId,
  token,
  submitting,
  onAllow,
  t,
}: {
  workspaceId: string
  token: AccessToken
  submitting: boolean
  onAllow: (entry: Integration) => void
  t: TFunction
}) {
  const [mailbox, setMailbox] = React.useState<Integration>()
  const [open, setOpen] = React.useState(false)
  const [error, setError] = React.useState("")
  const [attempt, retry] = React.useReducer((value) => value + 1, 0)

  React.useEffect(() => {
    let active = true
    listIntegrations(token, workspaceId)
      .then((entries) => {
        if (!active) return
        const entry = entries.find((item) => item.provider === "mailbox")
        if (entry) setMailbox(entry)
        else setError(t("未找到匹配的集成"))
      })
      .catch((reason) => {
        if (active) setError(getErrorMessage(reason, t))
      })
    return () => {
      active = false
    }
  }, [attempt, token, workspaceId, t])

  if (error)
    return (
      <>
        <p role="alert" className="text-destructive">
          {error}
        </p>
        <Button
          type="button"
          size="sm"
          disabled={submitting}
          onClick={() => {
            setError("")
            retry()
          }}
        >
          {t("重试")}
        </Button>
      </>
    )

  const connected = mailbox?.status === "connected"
  return (
    <>
      {connected && mailbox.mailbox_email && (
        <span className="order-first mr-auto self-center text-xs wrap-anywhere text-muted-foreground">
          {mailbox.mailbox_email}
        </span>
      )}
      <Button
        type="button"
        size="sm"
        disabled={!mailbox || submitting}
        onClick={() => (connected ? onAllow(mailbox) : setOpen(true))}
      >
        {t(!mailbox ? "正在加载集成" : connected ? "允许并继续" : "绑定邮箱")}
      </Button>
      {open && mailbox && (
        <MailboxDialog
          inChat
          integration={mailbox}
          workspaceId={workspaceId}
          token={token}
          onClose={() => setOpen(false)}
          onConnected={(entry) => {
            setOpen(false)
            setMailbox(entry)
            onAllow(entry)
          }}
        />
      )}
    </>
  )
}
