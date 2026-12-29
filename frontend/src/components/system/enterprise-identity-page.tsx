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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { copyText } from "@/lib/clipboard"
import { displayWorkspaceName } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import {
  listEnterpriseConnections,
  saveEnterpriseConnection,
  type EnterpriseConnection,
  type EnterpriseProvider,
} from "@/lib/api/enterprise-identity"
import { usePanelRequest, type SystemPanelProps } from "./system-panel"

const providerLabels = {
  feishu: "飞书",
  dingtalk: "钉钉",
  wecom: "企业微信",
  oidc: "通用 OIDC",
} as const satisfies Record<EnterpriseProvider, string>
const providers = Object.keys(providerLabels) as EnterpriseProvider[]
const providerConsoleUrls = {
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
      const connections = await listEnterpriseConnections(token, workspaceId)
      if (requestId !== loadRequestRef.current) return
      const next = { workspaceId, connections }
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
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    // Data reload is intentionally keyed only by authentication and workspace.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [token, workspaceId])

  const provider = selectedProvider
  const isOidc = provider === "oidc"
  const current = data?.connections.find((item) => item.provider === provider)
  const form = drafts[provider] ?? {
    name: current?.name ?? t(providerLabels[provider]),
    clientId: current?.client_id ?? "",
    clientSecret: "",
    tenantId: current?.issuer_url ?? current?.tenant_id ?? "",
    agentId: current?.agent_id ?? "",
    enabled: current?.enabled ?? true,
  }
  const changingSource =
    current &&
    ((provider !== "wecom" && current.client_id !== form.clientId.trim()) ||
      (current.issuer_url ?? current.tenant_id) !== form.tenantId.trim())
  const requiresSecret = !current?.has_client_secret || (isOidc && changingSource)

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
          ...(isOidc
            ? { issuer_url: form.tenantId.trim() }
            : { tenant_id: form.tenantId.trim() }),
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
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("企业登录")}</CardTitle>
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

  return (
    <div className="grid gap-4 pb-6">
      {header}
      <Card className="min-w-0" aria-busy={busy} inert={busy}>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{form.name || t("企业登录")}</CardTitle>
          <FilterDropdown
            className="h-9 w-fit"
            value={provider}
            onChange={(value) =>
              setSelectedProvider(value as EnterpriseProvider)
            }
            ariaLabel={t("选择登录平台")}
            options={providers.map((item) => ({
              value: item,
              label: t(providerLabels[item]),
            }))}
          />
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4 md:grid-cols-2">
          <FieldDescription className="md:col-span-2">
            {t("首次企业登录会创建独立的普通成员账号。再次登录时会使用同一账号。")}
            {isOidc && (
              <>
                {" "}
                {t(
                  "支持 Keycloak、Authing、Okta 和 Microsoft Entra ID 等。请在身份源限制应用访问范围。"
                )}
              </>
            )}
          </FieldDescription>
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
                {t(isOidc ? "Client ID" : "应用 ID")}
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
              {t(isOidc ? "Client Secret" : "应用密钥")}
            </FieldLabel>
            <Input
              id={`${provider}-secret`}
              type="password"
              value={form.clientSecret}
              maxLength={4096}
              autoComplete="new-password"
              placeholder={
                !requiresSecret ? t("留空以保留当前密钥") : t("请输入应用密钥")
              }
              onChange={(event) =>
                updateForm("clientSecret", event.target.value)
              }
            />
            {changingSource ? (
              <FieldDescription className="text-destructive">
                {t(
                  isOidc
                    ? "更改 Issuer 或 Client ID 会撤销此连接的会话，下次登录将创建新账号。请重新输入密钥。"
                    : "更改应用或企业 ID 会撤销此连接的会话，下次登录将创建新账号。"
                )}
              </FieldDescription>
            ) : current?.client_secret_hint ? (
              <FieldDescription>
                {t("当前密钥提示：{hint}", {
                  hint: current.client_secret_hint,
                })}
              </FieldDescription>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${provider}-tenant`}>
              {t(isOidc ? "Issuer URL" : "企业 ID")}
            </FieldLabel>
            <Input
              id={`${provider}-tenant`}
              type={isOidc ? "url" : "text"}
              placeholder={
                isOidc
                  ? t("例如 https://sso.example.com/realms/company")
                  : undefined
              }
              value={form.tenantId}
              maxLength={255}
              required
              onChange={(event) => updateForm("tenantId", event.target.value)}
            />
            {isOidc && (
              <FieldDescription>
                {t(
                  "填写身份源的签发方地址，支持内网域名和 IP。无需填写发现文档路径。"
                )}
              </FieldDescription>
            )}
            {isOidc && form.tenantId.trim().startsWith("http://") && (
              <FieldDescription className="text-destructive">
                {t("HTTP 会明文传输客户端密钥和令牌，请仅在可信网络中使用。")}
              </FieldDescription>
            )}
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
            {!isOidc && (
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
            )}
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
                  isOidc
                    ? "在身份源中创建支持授权码和 PKCE（S256）的 Web 应用，将此地址登记为重定向 URI。"
                    : provider === "wecom"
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
            disabled={
              busy ||
              (isOidc &&
                (!form.name.trim() ||
                  !form.clientId.trim() ||
                  !form.tenantId.trim() ||
                  (!!requiresSecret && !form.clientSecret.trim())))
            }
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
    </div>
  )
}
