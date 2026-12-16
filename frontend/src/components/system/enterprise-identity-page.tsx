"use client"

import * as React from "react"
import {
  CopyIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SaveIcon,
} from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { copyText } from "@/lib/clipboard"
import { displayWorkspaceName } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import {
  bindEnterpriseIdentity,
  listEnterpriseConnections,
  listEnterpriseIdentities,
  saveEnterpriseConnection,
  type EnterpriseConnection,
  type EnterpriseIdentity,
  type EnterpriseProvider,
} from "@/lib/api/enterprise-identity"
import { listAllWorkspaceMembers, type WorkspaceMember } from "@/lib/api/system"
import { usePanelRequest, type SystemPanelProps } from "./system-panel"

const providers: EnterpriseProvider[] = ["feishu", "dingtalk", "wecom"]
const providerConsoleUrls: Record<EnterpriseProvider, string> = {
  feishu: "https://open.feishu.cn/app",
  dingtalk: "https://open-dev.dingtalk.com/",
  wecom: "https://work.weixin.qq.com/wework_admin/frame#apps",
}

type ConnectionForm = {
  name: string
  clientId: string
  clientSecret: string
  tenantId: string
  agentId: string
  enabled: boolean
}

export type EnterpriseIdentitySnapshot = {
  workspaceId: string
  connections: EnterpriseConnection[]
  identities: EnterpriseIdentity[]
  members: WorkspaceMember[]
}

export function EnterpriseIdentityPage({
  snapshot,
  onSnapshot,
}: SystemPanelProps<EnterpriseIdentitySnapshot>) {
  const { t } = useLanguage()
  const session = useSession()
  const {
    notify,
    selectWorkspace,
    selectedWorkspaceId,
    getToken,
    isAuthenticated,
  } = session
  const token = isAuthenticated ? getToken : null
  const workspaces = session.workspaces.filter(
    (item) => item.status === "active"
  )
  const workspaceId =
    (selectedWorkspaceId &&
    workspaces.some((item) => item.id === selectedWorkspaceId)
      ? selectedWorkspaceId
      : workspaces[0]?.id) ?? ""
  const [settings, setSettings] = React.useState(snapshot)
  const data = settings?.workspaceId === workspaceId ? settings : undefined
  const [drafts, setDrafts] = React.useState<
    Partial<Record<EnterpriseProvider, ConnectionForm>>
  >({})
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [saving, setSaving] = React.useState<EnterpriseProvider | null>(null)
  const [selectedProvider, setSelectedProvider] =
    React.useState<EnterpriseProvider>("feishu")
  const loadRequestRef = usePanelRequest()
  const busy = loading || saving !== null

  async function load() {
    const requestId = ++loadRequestRef.current
    if (!token || !workspaceId) return
    setLoading(true)
    setLoadError("")
    try {
      const [nextConnections, nextIdentities, nextMembers] = await Promise.all([
        listEnterpriseConnections(token, workspaceId),
        listEnterpriseIdentities(token, workspaceId),
        listAllWorkspaceMembers(token, workspaceId),
      ])
      if (requestId !== loadRequestRef.current) return
      const next = {
        workspaceId,
        connections: nextConnections,
        identities: nextIdentities,
        members: nextMembers.filter((item) => item.user.is_active),
      }
      setSettings(next)
      setDrafts({})
      onSnapshot?.(next)
    } catch (error) {
      if (requestId !== loadRequestRef.current) return
      const message = getErrorMessage(error, t)
      setLoadError(message)
      setSettings(undefined)
      onSnapshot?.(undefined)
      notify("error", message)
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false)
    }
  }

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    // Data reload is intentionally keyed only by authentication and workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, workspaceId])

  const provider = selectedProvider
  const current = data?.connections.find((item) => item.provider === provider)
  const form = drafts[provider] ?? {
    name:
      current?.name ??
      t(
        provider === "feishu"
          ? "飞书"
          : provider === "dingtalk"
            ? "钉钉"
            : "企业微信"
      ),
    clientId: current?.client_id ?? "",
    clientSecret: "",
    tenantId: current?.tenant_id ?? "",
    agentId: current?.agent_id ?? "",
    enabled: current?.enabled ?? true,
  }

  function updateForm(field: keyof ConnectionForm, value: string | boolean) {
    setDrafts((previous) => ({
      ...previous,
      [provider]: { ...(previous[provider] ?? form), [field]: value },
    }))
  }

  async function save() {
    if (!token || !data || busy) return
    const requestId = loadRequestRef.current
    setSaving(provider)
    try {
      const saved = await saveEnterpriseConnection(
        token,
        workspaceId,
        provider,
        {
          name: form.name,
          ...(provider === "wecom" ? {} : { client_id: form.clientId }),
          ...(form.clientSecret ? { client_secret: form.clientSecret } : {}),
          tenant_id: form.tenantId.trim(),
          ...(form.agentId ? { agent_id: form.agentId } : {}),
          enabled: form.enabled,
        }
      )
      if (requestId !== loadRequestRef.current) return
      onSnapshot?.({
        ...data,
        connections: [
          ...data.connections.filter((item) => item.provider !== provider),
          saved,
        ],
      })
      notify("success", t("企业登录配置已保存"))
      await load()
    } catch (error) {
      if (requestId === loadRequestRef.current) {
        notify("error", getErrorMessage(error, t))
      }
    } finally {
      setSaving(null)
    }
  }

  async function bind(identity: EnterpriseIdentity, userId: string) {
    if (!token || !data || busy) return
    const requestId = loadRequestRef.current
    setLoading(true)
    try {
      const updated = await bindEnterpriseIdentity(
        token,
        workspaceId,
        identity.id,
        userId || null
      )
      if (requestId !== loadRequestRef.current) return
      const next = {
        ...data,
        identities: data.identities.map((item) =>
          item.id === updated.id ? updated : item
        ),
      }
      setSettings(next)
      onSnapshot?.(next)
      notify("success", t(userId ? "企业身份已绑定" : "企业身份已解除绑定"))
    } catch (error) {
      if (requestId === loadRequestRef.current) {
        notify("error", getErrorMessage(error, t))
      }
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false)
    }
  }

  async function handleCopy(value: string) {
    try {
      await copyText(value)
      notify("success", t("已复制"))
    } catch {
      notify("error", t("复制失败"))
    }
  }

  if (!workspaceId) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          {t("暂无可管理工作空间")}
        </CardContent>
      </Card>
    )
  }

  const callbackValue = current
    ? provider === "wecom"
      ? new URL(current.callback_url).host
      : current.callback_url
    : ""
  const copyCallbackLabel = t(
    provider === "wecom" ? "复制授权回调域" : "复制回调地址"
  )

  const header = (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
        <div>
          <CardTitle>{t("企业登录")}</CardTitle>
          <CardDescription>
            {t(
              "每个身份源固定连接一个工作空间，权限仍由 NexaFlow 成员关系决定"
            )}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <FilterDropdown
            className="h-9 w-fit max-w-56"
            value={workspaceId}
            onChange={selectWorkspace}
            ariaLabel={t("选择工作空间")}
            options={workspaces.map((workspace) => ({
              value: workspace.id,
              label: displayWorkspaceName(workspace, t),
            }))}
          />
          <Button
            variant="outline"
            size="icon"
            onClick={() => void load()}
            disabled={busy}
            aria-label={t("刷新")}
            title={t("刷新")}
          >
            <RefreshCwIcon className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
      </CardHeader>
    </Card>
  )

  if (!data) {
    return (
      <div className="grid gap-4 pb-6">
        {header}
        <Card>
          <CardContent className="grid min-h-96 place-items-center text-sm text-muted-foreground">
            {loadError ? (
              <p role="alert">{loadError}</p>
            ) : (
              <span role="status">{t("正在加载")}</span>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const { identities, members } = data
  return (
    <div className="grid gap-4 pb-6">
      {header}
      <Card className="min-w-0" aria-busy={busy} inert={busy}>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{form.name || t("企业登录")}</CardTitle>
            <CardDescription>
              {t(
                provider === "feishu"
                  ? "配置应用凭证，企业信息将在首次成功登录时自动识别"
                  : "配置服务商应用凭证和租户标识"
              )}
            </CardDescription>
          </div>
          <FilterDropdown
            className="h-9 w-fit"
            value={provider}
            onChange={(value) =>
              setSelectedProvider(value as EnterpriseProvider)
            }
            ariaLabel={t("选择登录平台")}
            options={providers.map((item) => ({
              value: item,
              label: t(
                item === "feishu"
                  ? "飞书"
                  : item === "dingtalk"
                    ? "钉钉"
                    : "企业微信"
              ),
            }))}
          />
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${provider}-name`}>
              {t("显示名称")}
            </FieldLabel>
            <Input
              id={`${provider}-name`}
              value={form.name}
              maxLength={120}
              onChange={(event) => updateForm("name", event.target.value)}
            />
          </Field>
          {provider !== "wecom" ? (
            <Field>
              <FieldLabel htmlFor={`${provider}-client`}>
                {t("应用 ID")}
              </FieldLabel>
              <Input
                id={`${provider}-client`}
                value={form.clientId}
                maxLength={255}
                onChange={(event) => updateForm("clientId", event.target.value)}
              />
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${provider}-secret`}>
              {t("应用密钥")}
            </FieldLabel>
            <Input
              id={`${provider}-secret`}
              type="password"
              value={form.clientSecret}
              maxLength={4096}
              autoComplete="new-password"
              placeholder={
                current?.has_client_secret
                  ? t("留空以保留当前密钥")
                  : t("请输入应用密钥")
              }
              onChange={(event) =>
                updateForm("clientSecret", event.target.value)
              }
            />
            {current?.client_secret_hint ? (
              <FieldDescription>
                {t("当前密钥提示：{hint}", {
                  hint: current.client_secret_hint,
                })}
              </FieldDescription>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${provider}-tenant`}>
              {t("企业 ID")}
            </FieldLabel>
            <Input
              id={`${provider}-tenant`}
              value={form.tenantId}
              maxLength={255}
              required
              onChange={(event) => updateForm("tenantId", event.target.value)}
            />
          </Field>
          {provider === "wecom" ? (
            <Field>
              <FieldLabel htmlFor="wecom-agent">
                {t("应用 Agent ID")}
              </FieldLabel>
              <Input
                id="wecom-agent"
                value={form.agentId}
                maxLength={255}
                onChange={(event) => updateForm("agentId", event.target.value)}
              />
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 md:col-span-2">
            <Button
              variant="link"
              className="h-auto w-fit justify-start px-0 py-0"
              asChild
            >
              <a
                href={providerConsoleUrls[provider]}
                target="_blank"
                rel="noreferrer"
              >
                {t("获取应用凭证")}
                <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
            <label className="flex items-center gap-2 text-sm text-muted-foreground max-sm:min-h-11">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) =>
                  updateForm("enabled", event.target.checked)
                }
              />
              {t("启用企业登录")}
            </label>
          </div>
          {current ? (
            <div className="grid min-w-0 gap-2 rounded-lg border bg-muted/20 p-3 text-xs md:col-span-2">
              <div className="font-medium">
                {t(provider === "wecom" ? "授权回调域" : "回调地址")}
              </div>
              <FieldDescription>
                {t(
                  provider === "wecom"
                    ? "回调由系统自动处理。将此域名复制到企业微信应用的 Web 登录授权回调域，并配置应用可信域名。"
                    : "回调由系统自动处理。将此地址复制到开放平台的重定向 URL，扫码确认后会自动返回 NexaFlow。"
                )}
              </FieldDescription>
              <div className="flex min-w-0 items-center gap-2">
                <code
                  className="min-w-0 flex-1 truncate max-sm:break-all max-sm:whitespace-normal"
                  title={callbackValue}
                >
                  {callbackValue}
                </code>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => void handleCopy(callbackValue)}
                  aria-label={copyCallbackLabel}
                  title={copyCallbackLabel}
                >
                  <CopyIcon />
                </Button>
              </div>
              <div className="font-medium">{t("工作空间登录地址")}</div>
              <div className="flex min-w-0 items-center gap-2">
                <code
                  className="min-w-0 flex-1 truncate max-sm:break-all max-sm:whitespace-normal"
                  title={current.login_url}
                >
                  {current.login_url}
                </code>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => void handleCopy(current.login_url)}
                  aria-label={t("复制登录地址")}
                  title={t("复制登录地址")}
                >
                  <CopyIcon />
                </Button>
              </div>
            </div>
          ) : null}
          <Button
            className="md:col-span-2"
            onClick={() => void save()}
            disabled={busy}
          >
            {saving === provider ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : (
              <SaveIcon />
            )}
            {t("保存")}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("企业身份绑定")}</CardTitle>
          <CardDescription>
            {t("首次扫码会自动创建普通成员；管理员可在此调整绑定或停用身份")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {identities.length ? (
            <div className="grid gap-2">
              {identities.map((identity) => (
                <div
                  key={identity.id}
                  className="grid gap-3 rounded-lg border p-3 md:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)] md:items-center"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      {identity.display_name || identity.subject_id}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {t(
                        identity.provider === "feishu"
                          ? "飞书"
                          : identity.provider === "dingtalk"
                            ? "钉钉"
                            : "企业微信"
                      )}{" "}
                      · {identity.email || identity.subject_id}
                    </div>
                  </div>
                  <FilterDropdown
                    disabled={busy}
                    value={identity.user_id ?? ""}
                    onChange={(value) => void bind(identity, value)}
                    ariaLabel={t("绑定 NexaFlow 成员")}
                    options={[
                      { value: "", label: t("停用此身份") },
                      ...members.map((member) => ({
                        value: member.user.id,
                        label: `${member.user.name} (${member.user.username})`,
                      })),
                    ]}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              {t("暂无企业身份")}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
