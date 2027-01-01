"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  FileLock2Icon,
  GlobeIcon,
  PlusIcon,
  RefreshCwIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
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
import { integrationCatalog } from "@/lib/integrations"
import { usePanelRequest, type SystemPanelProps } from "./system-panel"

const MAX_RULES = 256

export function SecurityCenter({
  snapshot,
  onSnapshot,
}: SystemPanelProps<NetworkPolicy>) {
  const { t } = useLanguage()
  const { getToken, notify } = useSession()
  const [policy, setPolicy] = React.useState(snapshot)
  const [rules, setRules] = React.useState(snapshot?.rules ?? [])
  const [error, setError] = React.useState<string>()
  const [busy, setBusy] = React.useState(true)
  const requestRef = usePanelRequest()

  const apply = React.useCallback(
    (next: NetworkPolicy) => {
      setPolicy(next)
      setRules(next.rules)
      onSnapshot?.(next)
    },
    [onSnapshot]
  )

  const load = React.useCallback(async () => {
    const request = ++requestRef.current
    setBusy(true)
    setError(undefined)
    try {
      const next = await getNetworkPolicy(getToken)
      if (request === requestRef.current) apply(next)
    } catch (cause) {
      if (request !== requestRef.current) return
      setPolicy(undefined)
      onSnapshot?.(undefined)
      setError(getErrorMessage(cause, t))
    } finally {
      if (request === requestRef.current) setBusy(false)
    }
  }, [apply, getToken, onSnapshot, requestRef, t])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
  }, [load])

  async function save() {
    if (!policy || busy) return
    const request = ++requestRef.current
    setBusy(true)
    setError(undefined)
    try {
      const next = await updateNetworkPolicy(getToken, {
        revision: policy.revision,
        rules: rules.map(({ domain, action }) => ({
          domain: domain.trim().toLowerCase(),
          action,
        })),
      })
      if (request !== requestRef.current) return
      apply(next)
      notify("success", t("网络策略已保存"))
    } catch (cause) {
      if (request !== requestRef.current) return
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
      if (request === requestRef.current) setBusy(false)
    }
  }

  const changed = JSON.stringify(rules) !== JSON.stringify(policy?.rules)
  const limits = {
    offline: t("部署已关闭联网命令"),
    allowlist: t("联网命令仅限部署允许的域名"),
    public: t("联网命令可申请访问公网域名"),
  }
  return (
    <div className="@container mx-auto w-full max-w-7xl">
      <header className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold tracking-tight">
          {t("安全中心")}
        </h1>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={load}
          disabled={busy}
        >
          <RefreshCwIcon />
          {t("刷新")}
        </Button>
        <p className="col-span-full text-sm leading-6 text-muted-foreground">
          {t("平台规则适用于所有工作空间。私网和云元数据地址始终禁止访问。")}
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="grid min-w-0 grid-cols-1 gap-4 @4xl:row-span-2 @4xl:grid-rows-subgrid">
          <Card className="min-w-0 gap-4 py-5" aria-busy={busy}>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">{t("沙箱网络策略")}</h2>
              {policy && changed && (
                <Badge variant="secondary">{t("未保存")}</Badge>
              )}
            </CardHeader>
            <CardContent className="flex min-w-0 flex-1 flex-col gap-4 text-sm">
              {policy ? (
                <>
                  <div className="flex min-w-0 items-start gap-2.5 rounded-lg bg-muted/60 px-3 py-2.5">
                    <GlobeIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="font-medium">
                        {policy.execution_enabled
                          ? limits[policy.command_network]
                          : t("沙箱未启用")}
                      </p>
                      {policy.command_network === "allowlist" &&
                        policy.command_domains.length > 0 && (
                          <p className="mt-1 max-h-28 overflow-y-auto font-mono text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">
                            {policy.command_domains.join(", ")}
                          </p>
                        )}
                    </div>
                  </div>
                  <DomainRules rules={rules} setRules={setRules} busy={busy} />
                </>
              ) : busy ? (
                <p
                  role="status"
                  className="grid min-h-60 place-items-center text-muted-foreground"
                >
                  {t("正在加载")}
                </p>
              ) : null}
              {error && (
                <p
                  role="alert"
                  className="[overflow-wrap:anywhere] text-destructive"
                >
                  {error}
                </p>
              )}
              {policy && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || rules.length >= MAX_RULES}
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
              )}
            </CardContent>
          </Card>
          {policy && <DedicatedDomains policy={policy} />}
        </div>
        <SecurityReference />
      </div>
    </div>
  )
}

function DomainRules({
  rules,
  setRules,
  busy,
}: {
  rules: NetworkRule[]
  setRules: (rules: NetworkRule[]) => void
  busy: boolean
}) {
  const { t } = useLanguage()
  const options = [
    { value: "deny", label: t("拒绝") },
    { value: "ask", label: t("每次询问") },
    { value: "allow", label: t("始终允许") },
  ]
  const lastInput = React.useRef<HTMLInputElement>(null)
  const previousCount = React.useRef(rules.length)
  React.useEffect(() => {
    if (rules.length > previousCount.current && rules.at(-1)?.domain === "") {
      lastInput.current?.focus()
    }
    previousCount.current = rules.length
  }, [rules])

  function edit(index: number, change: Partial<NetworkRule>) {
    setRules(
      rules.map((rule, i) => (i === index ? { ...rule, ...change } : rule))
    )
  }

  return (
    <section
      className="flex min-w-0 flex-1 flex-col gap-3"
      aria-label={t("域名规则")}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{t("域名规则")}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {rules.length} / {MAX_RULES}
        </span>
      </div>
      {rules.length === 0 ? (
        <p className="grid flex-1 place-items-center rounded-lg border border-dashed px-3 py-5 text-center text-muted-foreground">
          {t("尚未添加域名规则")}
        </p>
      ) : (
        <div className="-m-1 grid max-h-72 grid-cols-1 gap-3 overflow-y-auto p-1 sm:gap-2">
          {rules.map((rule, index) => (
            <div
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 max-sm:rounded-lg max-sm:bg-muted/40 max-sm:p-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
              key={index}
            >
              <Input
                ref={index === rules.length - 1 ? lastInput : undefined}
                aria-label={t("公网域名 {n}", { n: index + 1 })}
                placeholder={t("例如 api.example.com")}
                autoCapitalize="off"
                autoComplete="off"
                spellCheck={false}
                maxLength={253}
                disabled={busy}
                className="col-span-2 bg-background font-mono sm:col-span-1"
                value={rule.domain}
                onChange={(event) =>
                  edit(index, { domain: event.target.value })
                }
              />
              <FilterDropdown
                ariaLabel={t("访问规则 {n}", { n: index + 1 })}
                value={rule.action}
                options={options}
                className="h-[var(--theme-control-large-height)] min-w-0"
                onChange={(value) =>
                  edit(index, { action: value as NetworkRule["action"] })
                }
                disabled={busy}
              />
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label={t("删除规则 {n}", { n: index + 1 })}
                title={t("删除规则 {n}", { n: index + 1 })}
                disabled={busy}
                onClick={() => setRules(rules.filter((_, i) => i !== index))}
              >
                <Trash2Icon />
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="mt-auto space-y-1 text-xs leading-5 text-muted-foreground">
        <p>
          {t(
            "默认每次询问。仅在完全访问对话中，且所有请求域名均设为始终允许时，联网命令才免于询问。规则不能突破部署限制。"
          )}
        </p>
        <p>
          {t(
            "拒绝任一域名会阻止整次访问，包括依赖安装和专用集成。最多配置 256 个精确域名。"
          )}
        </p>
      </div>
    </section>
  )
}

function SecurityReference() {
  const { t } = useLanguage()
  const limits = [
    {
      icon: FileLock2Icon,
      title: t("文件与下载"),
      description: t(
        "每次运行使用独立的文件空间。单个生成文件上限为 5 MiB，下载链接 24 小时后过期。"
      ),
    },
    {
      icon: TerminalIcon,
      title: t("命令执行"),
      description: t(
        "普通 Bash 保持离线。单条命令最长运行 300 秒，联网命令每次最多申请 8 个域名。"
      ),
    },
    {
      icon: WrenchIcon,
      title: t("工具与依赖"),
      description: t(
        "工具须经授权。安装命令或技能依赖时，即使启用完全访问也须逐次批准。"
      ),
    },
  ]
  const links = [
    { href: "/system/permissions?type=tools", label: t("工具授权") },
    { href: "/app/tools/integrations", label: t("集成") },
    { href: "/system/security", label: t("会话安全") },
    { href: "/system/audit", label: t("审计日志") },
  ]
  return (
    <aside className="grid min-w-0 grid-cols-1 gap-4 @4xl:row-span-2 @4xl:grid-rows-subgrid">
      <Card className="gap-4 py-5">
        <CardHeader>
          <h2 className="text-base font-semibold">{t("运行限制")}</h2>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-5 text-sm">
            {limits.map(({ icon: Icon, title, description }) => (
              <div key={title}>
                <dt className="flex items-center gap-2 font-medium">
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  {title}
                </dt>
                <dd className="mt-1.5 text-sm leading-6 text-muted-foreground">
                  {description}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      <Card className="gap-3 py-5">
        <CardHeader>
          <h2 className="text-base font-semibold">{t("相关设置")}</h2>
        </CardHeader>
        <CardContent>
          <nav aria-label={t("相关设置")} className="grid gap-1">
            {links.map(({ href, label }) => (
              <Button
                key={href}
                asChild
                variant="ghost"
                className="h-auto min-h-10 justify-between px-2 text-left whitespace-normal"
              >
                <Link href={href}>
                  {label}
                  <ArrowUpRightIcon className="text-muted-foreground" />
                </Link>
              </Button>
            ))}
          </nav>
        </CardContent>
      </Card>
    </aside>
  )
}

function DedicatedDomains({ policy }: { policy: NetworkPolicy }) {
  const { t } = useLanguage()
  const { package_domains, deployment_egress, integration_domains } = policy
  const listClassName =
    "grid grid-cols-1 gap-3 rounded-lg bg-muted/50 p-3 @xl:grid-cols-[repeat(2,minmax(0,1fr))_minmax(0,2fr)]"
  const denied = new Set(
    policy.rules
      .filter((rule) => rule.action === "deny")
      .map((rule) => rule.domain)
  )
  function row(label: string, domains: string[], registry = false) {
    const blocked = domains.some((host) => denied.has(host))
    const missing =
      registry && domains.some((host) => !deployment_egress.includes(host))
    return (
      <div className="col-span-full grid min-w-0 grid-cols-1 items-baseline gap-y-1 @xl:grid-cols-subgrid">
        <dt className="flex flex-wrap items-center gap-2 font-medium @xl:col-span-2 @xl:grid @xl:grid-cols-subgrid">
          {label}
          {(blocked || missing) && (
            <span className="flex min-w-0 flex-wrap gap-2">
              {blocked && <Badge variant="destructive">{t("拒绝")}</Badge>}
              {missing && (
                <Badge variant="secondary" className="max-w-full whitespace-normal">
                  {t("部署未放行")}
                </Badge>
              )}
            </span>
          )}
        </dt>
        <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">
          {domains.join(", ")}
        </dd>
      </div>
    )
  }
  return (
    <Card className="min-w-0 gap-4 py-5">
      <CardHeader>
        <h2 className="text-base font-semibold">{t("专用域名")}</h2>
        <CardDescription className="leading-6">
          {t(
            "这些域名仅供对应操作使用，不会授予普通命令联网权限。询问和始终允许仅适用于联网命令。"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="@container grid min-w-0 grid-cols-1 gap-4 text-sm">
        <dl className={listClassName}>
          {row(t("Python 依赖安装"), package_domains.python, true)}
          {row(t("npm 依赖安装"), package_domains.node, true)}
        </dl>
        <div className="grid min-w-0 gap-1">
          {integrationCatalog.map(({ provider, name: label, icon }) => {
            if (provider === "mailbox") return null
            const group = integration_domains[provider]
            if (!group) return null
            const name = t(label)
            const domains = new Set(Object.values(group).flat())
            const blocked = [...domains].some((host) => denied.has(host))
            return (
              <details key={provider} className="group min-w-0">
                <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2.5 rounded-md py-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  <Image
                    src={icon}
                    alt=""
                    width={20}
                    height={20}
                    className="size-5 shrink-0 object-contain"
                  />
                  {name}
                  {blocked && (
                    <Badge variant="destructive">{t("含被拒绝的域名")}</Badge>
                  )}
                  <span className="ml-auto text-xs font-normal text-muted-foreground">
                    {t("域名数 {n}", { n: domains.size })}
                  </span>
                  <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
                </summary>
                <dl className={listClassName}>
                  {row(t("安装 {name}", { name }), group.install)}
                  {group.login && row(t("登录 {name}", { name }), group.login)}
                  {row(t("调用 {name}", { name }), group.invoke)}
                  {group.invoke_lark && row(t("调用 Lark"), group.invoke_lark)}
                </dl>
              </details>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}
