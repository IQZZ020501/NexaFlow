"use client"

import * as React from "react"
import { ExternalLinkIcon, LoaderCircleIcon } from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { connectMailbox, type Integration } from "@/lib/api/integrations"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

function serverDomain(email: string) {
  const parts = email.trim().toLowerCase().split("@")
  if (parts.length !== 2 || !parts[0]) return null
  const domain = parts[1]
  if (domain === "qq.com" || domain === "foxmail.com") return "qq.com"
  if (domain === "163.com" || domain === "126.com") return domain
  return null
}

export function MailboxDialog({
  integration,
  inChat = false,
  token,
  workspaceId,
  onClose,
  onConnected,
}: {
  integration: Integration
  inChat?: boolean
  token: AccessToken
  workspaceId: string
  onClose: () => void
  onConnected: (result: Integration) => void
}) {
  const { t } = useLanguage()
  const [email, setEmail] = React.useState(integration.mailbox_email ?? "")
  const [imap, setImap] = React.useState("")
  const [smtp, setSmtp] = React.useState("")
  const [port, setPort] = React.useState<465 | 587>(465)
  const [error, setError] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const request = React.useRef<AbortController | null>(null)
  const password = React.useRef<HTMLInputElement>(null)
  const domain = serverDomain(email)
  const codeHelp = !domain
    ? t(
        "在邮箱设置中开启 IMAP 和 SMTP，生成客户端授权码或应用专用密码。授权码将加密保存。"
      )
    : domain === "qq.com"
      ? t(
          "登录 QQ 邮箱，在「设置」中开启 IMAP/SMTP 服务。按提示验证身份，生成授权码并粘贴到这里。"
        )
      : t(
          "登录网易邮箱，进入「设置 → POP/SMTP/IMAP」，开启 IMAP/SMTP 服务。验证后立即复制授权码并粘贴到这里，授权码仅显示一次。"
        )
  const rebind = integration.status !== "disconnected"

  React.useLayoutEffect(() => () => request.current?.abort(), [])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || !password.current) return
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError("")
    try {
      const connection = connectMailbox(
        token,
        workspaceId,
        {
          email: email.trim(),
          password: password.current.value,
          imap_host: domain ? `imap.${domain}` : imap.trim(),
          smtp_host: domain ? `smtp.${domain}` : smtp.trim(),
          smtp_port: domain ? 465 : port,
        },
        controller.signal
      )
      password.current.value = ""
      const result = await connection
      if (!controller.signal.aborted) onConnected(result)
    } catch (reason) {
      if (controller.signal.aborted) return
      setError(getErrorMessage(reason, t))
      setPending(false)
      request.current = null
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="grid-cols-1 max-sm:p-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(rebind ? "重新绑定邮箱" : "绑定邮箱")}</DialogTitle>
          <DialogDescription>
            {t(
              inChat
                ? "绑定成功后，此 Agent 将获得刚才列出的权限，并继续当前任务。"
                : rebind
                  ? "重新绑定后，需再次授权 Agent 使用此邮箱。"
                  : "邮箱仅绑定到你在此工作空间的个人账号。首次使用时，请确认每个 Agent 的访问范围。"
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-4"
          onSubmit={submit}
          autoComplete="off"
        >
          <Field>
            <FieldLabel htmlFor="mailbox-email">{t("邮箱地址")}</FieldLabel>
            <Input
              id="mailbox-email"
              type="email"
              autoComplete="off"
              required
              maxLength={254}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                setImap("")
                setSmtp("")
                setPort(465)
                setError("")
              }}
              disabled={pending}
            />
            <FieldDescription className="text-xs wrap-anywhere">
              {domain
                ? t(
                    "收信 imap.{domain}:993 · 发信 smtp.{domain}:465，均使用 SSL/TLS。",
                    { domain }
                  )
                : t(
                    "QQ、163 和 126 邮箱自动配置服务器，其他邮箱请填写服务商提供的公网主机名。"
                  )}
            </FieldDescription>
          </Field>
          {!domain && email.includes("@") && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="mailbox-imap">{t("IMAP 主机")}</FieldLabel>
                <Input
                  id="mailbox-imap"
                  required
                  maxLength={253}
                  disabled={pending}
                  value={imap}
                  onChange={(event) => setImap(event.target.value)}
                />
                <FieldDescription className="text-xs">
                  {t("993 · SSL/TLS")}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="mailbox-smtp">{t("SMTP 主机")}</FieldLabel>
                <Input
                  id="mailbox-smtp"
                  required
                  maxLength={253}
                  disabled={pending}
                  value={smtp}
                  onChange={(event) => setSmtp(event.target.value)}
                />
                <FilterDropdown
                  ariaLabel={t("SMTP 端口和加密方式")}
                  disabled={pending}
                  value={String(port)}
                  onChange={(value) => setPort(value === "587" ? 587 : 465)}
                  options={[
                    { value: "465", label: t("465 · SSL/TLS") },
                    { value: "587", label: t("587 · STARTTLS") },
                  ]}
                />
              </Field>
            </div>
          )}
          <Field>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <FieldLabel htmlFor="mailbox-password">
                {t("邮箱授权码")}
              </FieldLabel>
              {domain && (
                <a
                  href={`https://mail.${domain}/`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t("获取授权码")}
                  <ExternalLinkIcon className="size-3" aria-hidden="true" />
                </a>
              )}
            </div>
            <Input
              key={JSON.stringify([email, imap, smtp, port])}
              ref={password}
              id="mailbox-password"
              type="password"
              required
              maxLength={512}
              autoComplete="new-password"
              disabled={pending}
              aria-describedby="mailbox-help"
            />
            <FieldDescription id="mailbox-help" className="text-xs">
              {codeHelp}
            </FieldDescription>
          </Field>
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              "Agent 读取的邮件和附件内容可能会发送给所选模型处理。请仅使用你信任的模型。"
            )}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              {t("取消")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && (
                <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
              )}
              {t(
                pending ? "正在验证邮箱…" : inChat ? "验证并授权" : "验证并绑定"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
