"use client"

import * as React from "react"
import Link from "next/link"
import { PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { ApiError } from "@/lib/api-client"
import {
  getNetworkPolicy,
  updateNetworkPolicy,
  type NetworkPolicy,
  type NetworkRule,
} from "@/lib/api/system"
import { getErrorMessage } from "@/lib/errors"

export function SecurityCenter() {
  const { t } = useLanguage()
  const { getToken, notify } = useSession()
  const [policy, setPolicy] = React.useState<NetworkPolicy | null>(null)
  const [rules, setRules] = React.useState<NetworkRule[]>([])
  const [error, setError] = React.useState<string>()
  const [busy, setBusy] = React.useState(true)

  function apply(next: NetworkPolicy) {
    setPolicy(next)
    setRules(next.rules)
  }

  const load = React.useCallback(async () => {
    setBusy(true)
    setError(undefined)
    try {
      apply(await getNetworkPolicy(getToken))
    } catch (cause) {
      setError(getErrorMessage(cause, t))
    } finally {
      setBusy(false)
    }
  }, [getToken, t])

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  async function save() {
    if (!policy) return
    setBusy(true)
    setError(undefined)
    try {
      apply(
        await updateNetworkPolicy(getToken, {
          revision: policy.revision,
          rules: rules.map(({ domain, action }) => ({
            domain: domain.trim().toLowerCase(),
            action,
          })),
        })
      )
      notify("success", t("网络策略已保存"))
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setError(t("其他管理员已修改策略，请刷新后重试。"))
      } else if (cause instanceof ApiError && cause.status === 422) {
        setError(
          t("请填写不重复的公网域名，不含协议、路径、端口、IP 或通配符。")
        )
      } else {
        setError(getErrorMessage(cause, t))
      }
    } finally {
      setBusy(false)
    }
  }

  const options = [
    { value: "deny", label: t("拒绝") },
    { value: "ask", label: t("每次询问") },
    { value: "allow", label: t("始终允许") },
  ]
  const changed = JSON.stringify(rules) !== JSON.stringify(policy?.rules)
  const limits = {
    offline: t("部署已关闭联网命令"),
    allowlist: t("联网命令仅限部署允许的域名"),
    public: t("联网命令可申请访问公网域名"),
  }
  return (
    <div className="grid min-w-0 gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("安全中心")}</CardTitle>
          <CardDescription>
            {t("平台规则适用于所有工作空间。私网和云元数据地址始终禁止访问。")}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <p>
            {t(
              "每次运行使用独立的文件空间。单个生成文件上限为 5 MiB，下载链接 24 小时后过期。"
            )}
          </p>
          <p>
            {t(
              "普通 Bash 保持离线。单条命令最长运行 300 秒，联网命令每次最多申请 8 个域名。"
            )}
          </p>
          <p>
            {t(
              "工具须经授权。安装命令或技能依赖时，即使启用完全访问也须逐次批准。"
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/system/permissions?type=tools">{t("工具授权")}</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/app/tools/integrations">{t("集成")}</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/system/security">{t("会话安全")}</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/system/audit">{t("审计日志")}</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between">
          <CardTitle>{t("沙箱网络策略")}</CardTitle>
          <Button variant="outline" size="sm" onClick={load} disabled={busy}>
            <RefreshCwIcon />
            {t("刷新")}
          </Button>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3 text-sm" aria-busy={busy}>
          {policy ? (
            <>
              <div className="rounded-lg bg-muted px-3 py-2">
                <p className="font-medium">
                  {policy.execution_enabled
                    ? limits[policy.command_network]
                    : t("沙箱未启用")}
                </p>
                {policy.command_network === "allowlist" && (
                  <p className="mt-1 font-mono text-xs break-all">
                    {policy.command_domains.join(", ")}
                  </p>
                )}
              </div>
              <p className="text-muted-foreground">
                {t(
                  "默认每次询问。仅在完全访问对话中，且所有请求域名均设为始终允许时，联网命令才免于询问。规则不能突破部署限制。"
                )}
              </p>
              <p className="text-muted-foreground">
                {t(
                  "拒绝任一域名会阻止整次访问，包括依赖安装和专用集成。最多配置 256 个精确域名。"
                )}
              </p>
              {rules.map((rule, index) => {
                const edit = (change: Partial<NetworkRule>) =>
                  setRules(
                    rules.map((item, i) =>
                      i === index ? { ...item, ...change } : item
                    )
                  )
                return (
                  <div
                    className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
                    key={index}
                  >
                    <Input
                      aria-label={t("公网域名 {n}", { n: index + 1 })}
                      placeholder={t("例如 api.example.com")}
                      autoCapitalize="off"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={253}
                      disabled={busy}
                      className="col-span-2 font-mono sm:col-span-1"
                      value={rule.domain}
                      onChange={(event) => edit({ domain: event.target.value })}
                    />
                    <FilterDropdown
                      ariaLabel={t("访问规则 {n}", { n: index + 1 })}
                      value={rule.action}
                      options={options}
                      onChange={(value) =>
                        edit({ action: value as NetworkRule["action"] })
                      }
                      disabled={busy}
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("删除规则 {n}", { n: index + 1 })}
                      disabled={busy}
                      onClick={() =>
                        setRules(rules.filter((_, i) => i !== index))
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                )
              })}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || rules.length >= 256}
                  onClick={() =>
                    setRules([...rules, { domain: "", action: "ask" }])
                  }
                >
                  <PlusIcon />
                  {t("添加域名")}
                </Button>
                <Button disabled={busy || !changed} onClick={save}>
                  {t("保存")}
                </Button>
              </div>
            </>
          ) : busy ? (
            <p role="status">{t("正在加载")}</p>
          ) : null}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
      {policy && <DedicatedDomains policy={policy} />}
    </div>
  )
}

function DedicatedDomains({ policy }: { policy: NetworkPolicy }) {
  const { t } = useLanguage()
  const { package_domains, deployment_egress, integration_domains } = policy
  const denied = new Set(
    policy.rules
      .filter((rule) => rule.action === "deny")
      .map((rule) => rule.domain)
  )
  const providers = {
    dida: t("滴答清单"),
    feishu: t("飞书"),
    tencent_meeting: t("腾讯会议"),
  }
  function row(label: string, domains: string[], registry = false) {
    const blocked = domains.some((host) => denied.has(host))
    const missing =
      registry && domains.some((host) => !deployment_egress.includes(host))
    return (
      <div
        key={label}
        className="grid min-w-0 items-start gap-1 py-2 sm:grid-cols-[minmax(9rem,1fr)_2fr] sm:gap-3"
      >
        <dt className="flex flex-wrap items-center gap-2 font-medium">
          {label}
          {blocked && <Badge variant="destructive">{t("拒绝")}</Badge>}
          {missing && <Badge variant="secondary">{t("部署未放行")}</Badge>}
        </dt>
        <dd className="font-mono text-xs leading-5 break-all text-muted-foreground">
          {domains.join(", ")}
        </dd>
      </div>
    )
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("专用域名")}</CardTitle>
        <CardDescription>
          {t(
            "这些域名仅供对应操作使用，不会授予普通命令联网权限。询问和始终允许仅适用于联网命令。"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="divide-y text-sm">
          {row(t("Python 依赖安装"), package_domains.python, true)}
          {row(t("npm 依赖安装"), package_domains.node, true)}
          {(Object.keys(providers) as Array<keyof typeof providers>).map(
            (provider) => {
              const group = integration_domains[provider]
              const name = providers[provider]
              return (
                <React.Fragment key={provider}>
                  {row(t("安装 {name}", { name }), group.install)}
                  {group.login && row(t("登录 {name}", { name }), group.login)}
                  {row(t("调用 {name}", { name }), group.invoke)}
                  {group.invoke_lark && row(t("调用 Lark"), group.invoke_lark)}
                </React.Fragment>
              )
            }
          )}
        </dl>
      </CardContent>
    </Card>
  )
}
